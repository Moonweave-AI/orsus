/* oxlint-disable @stylistic/max-len -- one-line slash item descriptors and handlers keep DocPage readable */
/**
 * The open Space page: shared header chrome, properties, Notion-grade block/source editor (with rich toggle,
 * Shiki code, 6-tone callout, one-click heading-to-toggle conversion, canonical `orsus://` `@` picker,
 * interactive date/reminder, emoji, and inline KaTeX math pickers), collapsible Subpages strip for pages with
 * child documents, outline rail, and backlinks.
 * @module @moonweaveai/orsus-experimental-client-ui-docs/DocPage
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  AtSign, Bookmark, CalendarDays, CheckSquare, ChevronDown, ChevronRight, Code2, Columns2, Database, File,
  FilePlus2, FileText, Film, FolderKanban, GitBranch, Globe, Heading1, Heading2, Heading3, Heading4, Image, Info,
  LayoutList, Link2, List, ListChecks, ListCollapse, ListOrdered, Minus, MousePointerClick, Music, Paperclip,
  Plus, Quote, RefreshCw, Rocket, Sigma, Smile, Sparkles, Table2, Target, Type, Upload, X,
} from 'lucide-react'
import { keyHint,
  FileTypeIcon, IconAgentPresetOutlineRegular, IconChevronDownOutlineRegular, IconChevronRightOutlineRegular,
  IconRightUpOutlineRegular, kit, renderTexToReact, useEntitySurface, Button, isComposingKey, formatUiPrimitiveText,
} from '@moonweaveai/orsus-client-ui-primitives'
import { addDays } from './calendar.ts'
import { CommentCounts } from './CommentCounts.tsx'
import type { BodyState, DocsController, Outcome } from './controller.ts'
import { changedBlock, EditHistory } from './history.ts'
import type { DocsT } from './locales.ts'
import { DIRECTIVE_BLOCK_TYPES, newBlockId, parseBlockPayload, parseBlocks, placeAnchor, serializeBlocks, type Block as MarkdownBlock } from './markdown.ts'
import { keepIds } from './AgentChanges.tsx'
import { FindBar, FindQuery } from './find.tsx'
import { MAX_COLUMNS, NotionSpecialBlock, readFileAsBase64 } from './NotionBlocks.tsx'
import { markdownLink, pastedBlocks } from './paste-blocks.ts'
import { ago, personOf, pickerItems } from './people.ts'
import { LocalizedTableBlock, renderInline } from './Rich.tsx'
import { SpaceDocHeader } from './SpaceDocHeader.tsx'
import { backlinksOf, docIcon, parseDocIcon } from './tree.ts'
import type { CommentEntity, DocEntity, DocRefFile, DocRefGoal, DocRefProject, DocRefTask, Person, SyncedBlockEntity } from './types.ts'
import css from './Docs.module.css'

const { IconButton, Badge, BlockEditor, CollapsedSummary, I, InlineProperty, PersonAvatar, PersonPicker, PropertyGrid, PropertyRow, searchEmojiCatalog, useRemembered } = kit

const DIRECTIVE_SET: ReadonlySet<string> = new Set(DIRECTIVE_BLOCK_TYPES)
const RICH_BASIC_VIEW_SET: ReadonlySet<string> = new Set(['rich_toggle', 'rich_code', 'rich_callout'])

interface FloatingAnchorRect {
  readonly top: number
  readonly left: number
}

type InlineToolPopover =
  | { readonly kind: 'emoji'; readonly blockId: string; readonly stripped: string; readonly caretOffset?: number; readonly anchor: FloatingAnchorRect }
  | { readonly kind: 'reminder'; readonly blockId: string; readonly stripped: string; readonly caretOffset?: number; readonly anchor: FloatingAnchorRect }
  | { readonly kind: 'inline_math'; readonly blockId: string; readonly stripped: string; readonly caretOffset?: number; readonly replaceRaw?: string; readonly anchor: FloatingAnchorRect }

/** Props of {@link DocPage}. */
export interface DocPageProps {
  readonly t: DocsT
  readonly lang: string
  readonly now: number
  readonly commands: DocsController
  readonly doc: DocEntity
  /** Reports a refused title. */
  readonly report?: (outcome: Outcome) => void
  readonly docs: readonly DocEntity[]
  readonly comments: readonly CommentEntity[]
  readonly people: readonly Person[]
  /** Live Host-persisted synced blocks from `workspaceStore.view('synced_block')`. */
  readonly syncedBlocks?: readonly SyncedBlockEntity[]
  /** Workspace tasks offered in the categorized `@` / `/task` object picker. */
  readonly tasks?: readonly DocRefTask[]
  /** Workspace files offered in the categorized `@` / `/file` object picker. */
  readonly files?: readonly DocRefFile[]
  /** Projects and goals of the Space that the page's properties offer. */
  readonly projects?: readonly DocRefProject[]
  readonly goals?: readonly DocRefGoal[]
  readonly body: BodyState
  readonly outlineOpen?: boolean
  readonly sourceMode?: boolean
  /** Open another doc. */
  readonly onOpen: (id: string) => void
  /** Open a file named by a file link. */
  readonly onOpenFile?: (id: string) => void
  /** Open a task named by a `task:` or `orsus://task/` link or bare task key. */
  readonly onOpenTask?: (id: string) => void
}

/** Change handler of a property row the page shows read-only. */
export const unchanged = (): void => undefined

/** The desktop app has no search of its own; a browser keeps its own. */
const DESKTOP = typeof window !== 'undefined' && window.location.protocol === 'orsus-app:'

function toEditorBlocks(text: string): MarkdownBlock[] {
  const parsed = parseBlocks(text)
  return parsed.length > 0 ? parsed : [{ id: 'b0', type: 'p', text: '' }]
}

/** Adapt canonical Markdown blocks so toggle/code/callout route through our rich NotionSpecialBlock cards. */
function toEditorViewBlock(block: MarkdownBlock): kit.Block {
  if (block.type === 'toggle') return { ...block, type: 'rich_toggle' }
  if (block.type === 'code') return { ...block, type: 'rich_code' }
  if (block.type === 'callout') return { ...block, type: 'rich_callout' }
  return block
}

/** Normalize blocks emitted by BlockEditor back to canonical Markdown blocks while preserving text across heading/toggle conversions. */
function fromEditorViewBlocks(next: readonly kit.Block[], prev: readonly MarkdownBlock[]): MarkdownBlock[] {
  const prevById = new Map(prev.map(b => [b.id, b]))
  return next.flatMap((view) => {
    // A block keeps its fields through the editor; a duplicate has a new id and nothing to fall back on.
    const raw = view as kit.Block & Partial<MarkdownBlock>

    const prevBlock = prevById.get(raw.id)
    // `toEditorViewBlocks` renames three types for the editor; here they get their stored names back.
    const rawType: string = raw.type
    const mappedType: MarkdownBlock['type'] = rawType === 'rich_toggle' ? 'toggle'
      : rawType === 'rich_code' ? 'code'
        : rawType === 'rich_callout' ? 'callout'
          : rawType as MarkdownBlock['type']
    let mappedText = raw.text

    // Preserve heading/paragraph text when using Turn Into -> Toggle Heading 1..3.
    if (
      (mappedType === 'toggle_h1' || mappedType === 'toggle_h2' || mappedType === 'toggle_h3')
      && prevBlock !== undefined
      && prevBlock.type !== 'toggle_h1' && prevBlock.type !== 'toggle_h2' && prevBlock.type !== 'toggle_h3'
      && prevBlock.text.trim() !== ''
    ) {
      const parsed = parseBlockPayload<{ title: string; body: string; open: boolean }>(mappedText, { title: '', body: '', open: true })
      if (parsed.title.trim() === '') {
        mappedText = JSON.stringify({ ...parsed, title: prevBlock.text })
      }
    }

    // Preserve title when turning a Toggle Heading back into a standard Heading or Paragraph.
    if (
      (mappedType === 'h1' || mappedType === 'h2' || mappedType === 'h3' || mappedType === 'h4' || mappedType === 'p')
      && prevBlock !== undefined
      && (prevBlock.type === 'toggle_h1' || prevBlock.type === 'toggle_h2' || prevBlock.type === 'toggle_h3')
      && mappedText.trim().startsWith('{')
    ) {
      const parsed = parseBlockPayload<{ title: string }>(mappedText, { title: '' })
      mappedText = parsed.title
    }

    const extra: Partial<MarkdownBlock> = {
      ...(raw.checked === undefined ? {} : { checked: raw.checked }),
      ...(raw.indent === undefined ? {} : { indent: raw.indent }),
      ...(raw.lang === undefined ? (prevBlock?.lang !== undefined && mappedType === 'code' ? { lang: prevBlock.lang } : {}) : { lang: raw.lang }),
      ...(raw.tone === undefined ? (prevBlock?.tone !== undefined && mappedType === 'callout' ? { tone: prevBlock.tone } : {}) : { tone: raw.tone }),
      ...(mappedType === 'callout' && (raw.icon ?? prevBlock?.icon) !== undefined ? { icon: raw.icon ?? prevBlock?.icon } : {}),
      ...(mappedType === 'callout' && (raw.agent ?? prevBlock?.agent) !== undefined ? { agent: raw.agent ?? prevBlock?.agent } : {}),
      ...(mappedType === 'toggle' && (raw.body ?? prevBlock?.body) !== undefined ? { body: raw.body ?? prevBlock?.body } : {}),
      ...(mappedType === 'toggle' && (raw.open ?? prevBlock?.open) !== undefined ? { open: raw.open ?? prevBlock?.open } : {}),
    }

    let calloutTail: readonly MarkdownBlock[] = []
    if (prevBlock?.type === 'callout' && mappedType !== 'callout' && mappedText.includes('\n')) {
      const sub = parseBlocks(mappedText)
      mappedText = sub[0]?.text ?? ''
      calloutTail = sub.slice(1).map(child => ({ ...child, id: newBlockId() }))
    }

    const block: MarkdownBlock = { id: raw.id, type: mappedType, text: mappedText, ...extra }
    if (calloutTail.length > 0) return [block, ...calloutTail]
    // A toggle turned into another kind of block leaves its content below it.
    const holdsBody = prevBlock?.type === 'toggle' ? prevBlock.body
      : prevBlock?.type === 'toggle_h1' || prevBlock?.type === 'toggle_h2' || prevBlock?.type === 'toggle_h3'
        ? parseBlockPayload<{ body: string }>(prevBlock.text, { body: '' }).body : undefined
    if (holdsBody === undefined || holdsBody === '' || mappedType === 'toggle' || mappedType.startsWith('toggle_h')) return [block]
    return [block, ...parseBlocks(holdsBody).map(child => ({ ...child, id: newBlockId() }))]
  })
}

/** The caret in one of the page's own text blocks. */
function caretIn(wrap: HTMLElement | null): { block: string; offset: number; text: string } | undefined {
  const field = document.activeElement
  const selection = window.getSelection()
  if (wrap === null || !(field instanceof HTMLElement) || field.dataset.bid === undefined || !wrap.contains(field)
    || selection === null || selection.rangeCount === 0 || !field.contains(selection.focusNode)) return undefined
  const range = document.createRange()
  range.selectNodeContents(field)
  range.setEnd(selection.focusNode as Node, selection.focusOffset)
  return { block: field.dataset.bid, offset: range.toString().length, text: field.textContent }
}

/** Put the caret back when redrawing took it: the block lost the focus or its text changed. */
function restoreCaret(wrap: HTMLElement | null, was: { block: string; offset: number; text: string }): void {
  const field = wrap?.querySelector<HTMLElement>(`[data-be-text][data-bid="${was.block}"]`)
  if (field === null || field === undefined || (document.activeElement === field && field.textContent === was.text)) return
  field.focus()
  const walker = document.createTreeWalker(field, NodeFilter.SHOW_TEXT)
  const range = document.createRange()
  range.selectNodeContents(field)
  range.collapse(false)
  let left = was.offset
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const length = (node.textContent ?? '').length
    if (left <= length) { range.setStart(node, left); range.collapse(true); break }
    left -= length
  }
  window.getSelection()?.removeAllRanges()
  window.getSelection()?.addRange(range)
}

/** Map an offset inside one replaced span using its unchanged prefix and suffix. */
function mapWithinSpan(oldSpan: string, newSpan: string, rel: number): number {
  let pre = 0
  const minLen = Math.min(oldSpan.length, newSpan.length)
  while (pre < minLen && oldSpan.charCodeAt(pre) === newSpan.charCodeAt(pre)) pre += 1
  if (rel <= pre) return rel
  let suf = 0
  while (
    suf < minLen - pre
    && oldSpan.charCodeAt(oldSpan.length - 1 - suf) === newSpan.charCodeAt(newSpan.length - 1 - suf)
  ) suf += 1
  if (rel >= oldSpan.length - suf) return newSpan.length - (oldSpan.length - rel)
  return Math.min(newSpan.length - suf, rel)
}

function splitLinesWithEnds(text: string): string[] {
  const out: string[] = []
  let start = 0
  for (let idx = text.indexOf('\n'); idx >= 0; idx = text.indexOf('\n', start)) {
    out.push(text.slice(start, idx + 1))
    start = idx + 1
  }
  if (start < text.length || out.length === 0) out.push(text.slice(start))
  return out
}

/**
 * Map a caret or selection offset from `before` to `after` so edits made earlier or later by another writer
 * keep the caret at its own place in the text.
 * @param before - previous raw Markdown text.
 * @param after - updated raw Markdown text.
 * @param offset - character index in `before`.
 * @returns corresponding character index in `after`.
 */
export function mapTextOffset(before: string, after: string, offset: number): number {
  const pos = Math.max(0, Math.min(before.length, offset))
  if (before === after) return pos
  const oldLines = splitLinesWithEnds(before)
  const newLines = splitLinesWithEnds(after)
  let top = 0
  const minLines = Math.min(oldLines.length, newLines.length)
  while (top < minLines && oldLines[top] === newLines[top]) top += 1
  let bot = 0
  while (
    bot < minLines - top
    && oldLines[oldLines.length - 1 - bot] === newLines[newLines.length - 1 - bot]
  ) bot += 1
  const aMid = oldLines.slice(top, oldLines.length - bot)
  const bMid = newLines.slice(top, newLines.length - bot)
  if (aMid.length * bMid.length > 250_000) return mapWithinSpan(before, after, pos)

  const lcs = Array.from({ length: aMid.length + 1 }, () => new Array<number>(bMid.length + 1).fill(0))
  const lenAt = (i: number, j: number): number => Number(lcs[i]?.[j])
  for (let i = aMid.length - 1; i >= 0; i -= 1) {
    const row = lcs[i] ?? []
    for (let j = bMid.length - 1; j >= 0; j -= 1) {
      row[j] = aMid[i] === bMid[j] ? lenAt(i + 1, j + 1) + 1 : Math.max(lenAt(i + 1, j), lenAt(i, j + 1))
    }
  }
  const segments: { changed: boolean; oldText: string; newText: string }[] = []
  const push = (changed: boolean, oldChunk: string, newChunk: string): void => {
    if (oldChunk === '' && newChunk === '') return
    const last = segments.at(-1)
    if (last !== undefined && last.changed === changed) {
      last.oldText += oldChunk
      last.newText += newChunk
    } else {
      segments.push({ changed, oldText: oldChunk, newText: newChunk })
    }
  }
  if (top > 0) {
    const head = oldLines.slice(0, top).join('')
    push(false, head, head)
  }
  let i = 0
  let j = 0
  while (i < aMid.length || j < bMid.length) {
    const oldLine = aMid[i] ?? ''
    const newLine = bMid[j] ?? ''
    if (i < aMid.length && j < bMid.length && oldLine === newLine) {
      push(false, oldLine, newLine)
      i += 1
      j += 1
    } else if (j >= bMid.length || (i < aMid.length && lenAt(i + 1, j) >= lenAt(i, j + 1))) {
      push(true, oldLine, '')
      i += 1
    } else {
      push(true, '', newLine)
      j += 1
    }
  }
  if (bot > 0) {
    const tail = oldLines.slice(oldLines.length - bot).join('')
    push(false, tail, tail)
  }
  if (segments.length === 0) return 0
  let oldAcc = 0
  let newAcc = 0
  for (const [idx, seg] of segments.entries()) {
    const oldEnd = oldAcc + seg.oldText.length
    const isLast = idx === segments.length - 1
    if (pos < oldEnd || isLast) {
      const rel = pos - oldAcc
      return newAcc + (seg.changed ? mapWithinSpan(seg.oldText, seg.newText, rel) : rel)
    }
    oldAcc = oldEnd
    newAcc += seg.newText.length
  }
  return after.length
}

/** Where the typed `/query` started, from the caret that stood after it. */
function slashStart(caret: number | undefined, text: string, stripped: string): number | undefined {
  return caret === undefined ? undefined : Math.max(0, caret - (text.length - stripped.length))
}

function isoDay(timestamp: number): string {
  const d = new Date(timestamp)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function statusBadge(t: DocsT, status: DocEntity['status']): ReactNode {
  switch (status) {
    case 'progress': return <Badge dot="accent">{t('prop.status.progress')}</Badge>
    case 'done': return <Badge dot="success">{t('prop.status.done')}</Badge>
    case 'todo': return <Badge dot="neutral">{t('prop.status.todo')}</Badge>
    case 'active': return <Badge dot="accent">{t('prop.status.active')}</Badge>
    case 'draft': return <Badge dot="warning">{t('prop.status.draft')}</Badge>
    case 'archived': return <Badge dot="neutral">{t('prop.status.archived')}</Badge>
    case undefined: return <Badge dot="neutral">{t('prop.status.unset')}</Badge>
  }
}

/**
 * Render one Space page (including legacy `folder` documents unified as full editable pages).
 * @param props - doc, its body, synced blocks, and the commands the page runs.
 * @returns the page column.
 */
export function DocPage(props: DocPageProps): ReactNode {
  const {
    t, lang, now, commands, doc, docs, comments, people, syncedBlocks = [], tasks = [], files = [], projects = [], goals = [],
    body, outlineOpen = false, sourceMode = false, onOpen, onOpenFile, onOpenTask, report,
  } = props
  const subpages = useMemo(
    () => docs
      .filter(candidate => candidate.trashed !== true && candidate.parent === doc.id)
      .toSorted((a, b) => a.order - b.order || a.title.localeCompare(b.title)),
    [docs, doc.id],
  )

  const [value, setValue] = useState<MarkdownBlock[]>(() => toEditorBlocks(body.text))
  const [rawText, setRawText] = useState(body.text)
  const [propsOpen, setPropsOpen] = useRemembered('docs.props', false)
  const [subpagesOpen, setSubpagesOpen] = useState(() => subpages.length > 0 || body.text.trim() === '')
  const [activeHeadingId, setActiveHeadingId] = useState<string | null>(null)
  const [headingAnchor, setHeadingAnchor] = useState<FloatingAnchorRect | null>(null)
  const [inlineTool, setInlineTool] = useState<InlineToolPopover | null>(null)
  const [emojiSearch, setEmojiSearch] = useState('')
  const [dateDraft, setDateDraft] = useState(() => isoDay(now))
  const [mathDraft, setMathDraft] = useState('E = mc^2')

  const readOnly = body.access !== undefined
  const [addingProps, setAddingProps] = useState(false)
  const [draftState, setDraftState] = useState<'idle' | 'busy' | 'failed' | 'unconfigured'>('idle')
  const draftAbort = useRef<AbortController | null>(null)
  useEffect(() => {
    setAddingProps(false)
    setDraftState('idle')
    return () => { draftAbort.current?.abort() }
  }, [doc.id])

  const editorWrapRef = useRef<HTMLDivElement>(null)
  const sourceAreaRef = useRef<HTMLTextAreaElement>(null)
  const editorFlushRef = useRef<(() => void) | null>(null)
  const pageRef = useRef<HTMLDivElement>(null)
  const [findQuery, setFindQuery] = useState('')
  const valueRef = useRef(value)
  valueRef.current = value
  const rawTextRef = useRef(rawText)
  rawTextRef.current = rawText
  const shownDoc = useRef(doc.id)
  shownDoc.current = doc.id
  const latestBodyText = useRef(body.text)
  latestBodyText.current = body.text

  const parsedDoc = useRef(doc.id)
  const caret = useRef<{ readonly block: string; readonly offset: number; readonly text: string } | undefined>(undefined)
  const sourceCaret = useRef<{ readonly start: number; readonly end: number; readonly dir: 'forward' | 'backward' | 'none' } | undefined>(undefined)

  const captureSourceCaret = (nextText: string): void => {
    const area = sourceAreaRef.current
    if (area === null || typeof document === 'undefined' || document.activeElement !== area) return
    const prevRaw = rawTextRef.current
    sourceCaret.current = {
      start: mapTextOffset(prevRaw, nextText, area.selectionStart),
      end: mapTextOffset(prevRaw, nextText, area.selectionEnd),
      dir: area.selectionDirection,
    }
  }

  useLayoutEffect(() => {
    // Re-parse only when switching documents or receiving a fresh Host epoch; local keystrokes never re-parse.
    const nextText = latestBodyText.current
    const next = toEditorBlocks(nextText)
    const samePage = parsedDoc.current === doc.id
    parsedDoc.current = doc.id
    caret.current = samePage ? caretIn(editorWrapRef.current) : undefined
    if (samePage) captureSourceCaret(nextText)
    else sourceCaret.current = undefined
    valueRef.current = samePage ? keepIds(valueRef.current, next) : next
    setValue(valueRef.current)
    rawTextRef.current = nextText
    setRawText(nextText)
    setActiveHeadingId(null)
    setHeadingAnchor(null)
    setInlineTool(null)
  }, [doc.id, body.epoch])

  // Apply wikilinks resolved into ids on this page's own save without clearing undo history.
  useLayoutEffect(() => {
    if (parsedDoc.current !== doc.id || body.text === rawTextRef.current) return
    if (commands.ui.getSnapshot().save !== 'saved') return
    caret.current = caretIn(editorWrapRef.current)
    captureSourceCaret(body.text)
    const next = keepIds(valueRef.current, toEditorBlocks(body.text))
    valueRef.current = next
    setValue(next)
    rawTextRef.current = body.text
    setRawText(body.text)
  }, [commands, doc.id, body.text, body.headRevisionId])

  // A block another writer changed or moved is redrawn; the caret returns to where it was in it.
  useLayoutEffect(() => {
    const was = caret.current
    caret.current = undefined
    if (was !== undefined) restoreCaret(editorWrapRef.current, was)
  }, [value])

  useLayoutEffect(() => {
    const was = sourceCaret.current
    sourceCaret.current = undefined
    const area = sourceAreaRef.current
    if (was === undefined || area === null) return
    if (typeof document !== 'undefined' && document.activeElement !== area) area.focus()
    area.setSelectionRange(was.start, was.end, was.dir)
  }, [rawText])

  const setComposing = (active: boolean): void => { commands.setComposing(active) }
  useLayoutEffect(() => {
    commands.onBeforeFlush(() => { editorFlushRef.current?.() })
    return () => {
      editorFlushRef.current?.()
      commands.onBeforeFlush(undefined)
      commands.blurEditor()
    }
  }, [commands, doc.id])

  useEffect(() => {
    setSubpagesOpen(subpages.length > 0 || latestBodyText.current.trim() === '')
  }, [doc.id, subpages.length])

  const { commentsOpen } = useSyncExternalStore(listener => commands.ui.subscribe(listener), () => commands.ui.getSnapshot())
  const { marks, commentCounts } = useMemo(() => {
    const mine = comments.filter(comment => comment.on.kind === 'doc' && comment.on.id === doc.id)
    const counts = new Map<string, number>()
    const placed = mine.flatMap((comment) => {
      const thread = mine.find(item => item.id === comment.parent) ?? comment
      // A reply whose first comment was deleted is not listed, so it is not counted either.
      if (thread.parent !== undefined) return []
      const at = thread.anchor === undefined || thread.resolved === true ? null : placeAnchor(value, thread.anchor)
      if (at === null) return []
      counts.set(at.block, (counts.get(at.block) ?? 0) + 1)
      return thread === comment ? [{ id: comment.id, block: at.block, from: at.from, to: at.to }] : []
    })
    return { marks: placed, commentCounts: counts }
  }, [comments, doc.id, value])
  const backlinks = backlinksOf(docs, doc.id)
  const ownerId = doc.owner
  const owner = ownerId === undefined ? undefined : personOf(people, ownerId)
  const creator = doc.by === undefined ? undefined : personOf(people, doc.by)
  const personAvatar = (person: Person, size: number): ReactNode => (
    <PersonAvatar id={person.id} name={person.name} kind={person.kind} avatar={person.avatar} size={size} presence />
  )
  const personChip = (person: Person, size = 18): ReactNode => <span className={css.row}>{personAvatar(person, size)}<span>{person.name}</span></span>

  const history = useRef(new EditHistory())
  useEffect(() => { history.current.clear() }, [doc.id, body.epoch])

  const show = useCallback((next: MarkdownBlock[]): void => {
    // Two changes in one handler must build on each other, not on the last rendered value.
    valueRef.current = next
    setValue(next)
    setRawText(serializeBlocks(next))
    commands.edit(doc.id, next)
  }, [commands, doc.id])

  const edit = useCallback((blocks: MarkdownBlock[]): void => {
    // `valueRef` holds the shown page, so a callback kept from an earlier page must not save it there.
    if (readOnly || shownDoc.current !== doc.id) return
    const next = blocks.length > 0 ? blocks : [{ id: 'b0', type: 'p' as const, text: '' }]
    history.current.record(valueRef.current, next, Date.now())
    show(next)
  }, [doc.id, readOnly, show])

  /** Put the caret, or the first field of a card, in a block once it is on screen. */
  const focusBlock = useCallback((blockId: string, fieldsOnly = false): void => {
    requestAnimationFrame(() => {
      const row = editorWrapRef.current?.querySelector<HTMLElement>(`:scope > div > [data-be-row][data-id="${blockId}"]`)
      const field = row?.querySelector<HTMLElement>(fieldsOnly
        ? 'textarea, input:not([type="file"]):not([type="date"])'
        : 'textarea, input:not([type="file"]):not([type="date"]), [data-be-text]')
      if (field === null || field === undefined) return
      field.focus()
      if (!field.isContentEditable) return
      const range = document.createRange()
      range.selectNodeContents(field)
      range.collapse(false)
      window.getSelection()?.removeAllRanges()
      window.getSelection()?.addRange(range)
    })
  }, [])

  const step = useCallback((direction: 'undo' | 'redo'): void => {
    if (readOnly) return
    const from = valueRef.current
    const to = history.current.step(direction, from)
    if (to === undefined) return
    show([...to])
    const target = changedBlock(from, to)
    if (target !== undefined) focusBlock(target)
  }, [focusBlock, readOnly, show])

  // A field of a card, or anything inside an embedded database, keeps its own undo.
  const ownsUndo = (target: EventTarget): boolean => target instanceof HTMLElement
    && (target instanceof HTMLInputElement || target.classList.contains(css.tableCellInput ?? '')
      || target.closest('[data-be-row][data-type="inline_db"], [data-be-row][data-type="linked_db"]') !== null)

  // The Edit menu's Undo arrives as an input type, without a key press.
  useEffect(() => {
    const wrap = editorWrapRef.current
    if (wrap === null || sourceMode) return
    const onHistory = (event: InputEvent): void => {
      if (event.inputType !== 'historyUndo' && event.inputType !== 'historyRedo' || event.target !== null && ownsUndo(event.target)) return
      event.preventDefault()
      step(event.inputType === 'historyUndo' ? 'undo' : 'redo')
    }
    wrap.addEventListener('beforeinput', onHistory, true)
    return () => { wrap.removeEventListener('beforeinput', onHistory, true) }
  }, [sourceMode, step])

  const editFromView = useCallback((nextView: kit.Block[]): void => {
    const before = new Set(valueRef.current.map(block => block.id))
    const next = fromEditorViewBlocks(nextView, valueRef.current)
    edit(next)
    // A card just inserted takes the focus, so its address or text can be typed at once.
    const added = next.filter(block => !before.has(block.id) && DIRECTIVE_SET.has(block.type))
    if (added.length === 1 && added[0] !== undefined) focusBlock(added[0].id, true)
  }, [edit, focusBlock])

  /** Store pasted or dropped files and show each as a picture, video, sound or file block. */
  const addFiles = useCallback((chosen: readonly File[], afterId: string | null): void => {
    void (async () => {
      let after = afterId
      for (const file of chosen) {
        const mediaType = file.type || 'application/octet-stream'
        let asset = null
        try {
          asset = await commands.uploadDocAsset({ docId: doc.id, name: file.name, mediaType, dataBase64: await readFileAsBase64(file) })
        } catch (unreadable) {
          void unreadable // An unreadable file and a refused upload are reported the same way.
        }
        if (asset === null) { report?.({ ok: false, key: 'block.media.uploadFailed' }); continue }
        const kind = mediaType.startsWith('image/') ? 'image' : mediaType.startsWith('video/') ? 'video' : mediaType.startsWith('audio/') ? 'audio' : 'file'
        const payload = kind === 'audio' ? { url: asset.uri, title: file.name, assetId: asset.id }
          : kind === 'file' ? { name: file.name, url: asset.uri, assetId: asset.id, size: `${Math.max(1, Math.round(file.size / 1024))} KB`, mime: mediaType, displayMode: 'card' }
            : { url: asset.uri, caption: kind === 'image' ? '' : file.name, assetId: asset.id }
        const block: MarkdownBlock = { id: newBlockId(), type: kind, text: JSON.stringify(payload) }
        const current = valueRef.current
        const at = current.findIndex(item => item.id === after)
        const empty = current[at]?.type === 'p' && current[at].text === ''
        edit(at < 0 ? [...current, block] : [...current.slice(0, empty ? at : at + 1), block, ...current.slice(at + 1)])
        after = block.id
      }
    })()
  }, [commands, doc.id, edit, report])

  const editSource = (next: string): void => {
    setRawText(next)
    setValue(toEditorBlocks(next))
    commands.editRaw(doc.id, next)
  }

  const updateBlockText = useCallback((blockId: string, nextText: string): void => {
    edit(valueRef.current.map(item => item.id === blockId ? { ...item, text: nextText } : item))
  }, [edit])

  /** Data fetched for something already on the page: it joins the step that put it there. */
  const fillIn = useCallback((blockId: string, change: (block: MarkdownBlock) => MarkdownBlock): void => {
    if (readOnly || shownDoc.current !== doc.id) return
    const fill = (block: MarkdownBlock): MarkdownBlock => (block.id === blockId ? change(block) : block)
    history.current.amend(fill)
    show(valueRef.current.map(fill))
  }, [doc.id, readOnly, show])

  const updateBlockFields = useCallback((blockId: string, patch: Partial<MarkdownBlock>): void => {
    edit(valueRef.current.map(item => item.id === blockId ? { ...item, ...patch } : item))
  }, [edit])

  const convertBlock = useCallback((blockId: string, nextBlock: MarkdownBlock): void => {
    edit(valueRef.current.map(item => item.id === blockId ? nextBlock : item))
    setActiveHeadingId(null)
  }, [edit])

  const measureBlockAnchor = useCallback((blockId: string): FloatingAnchorRect => {
    const sel = typeof window !== 'undefined' ? window.getSelection() : null
    if (sel !== null && sel.rangeCount > 0) {
      const rangeRect = sel.getRangeAt(0).getBoundingClientRect()
      if (rangeRect.width > 0 || rangeRect.height > 0) {
        return {
          top: Math.min(window.innerHeight - 220, rangeRect.bottom + 8),
          left: Math.min(window.innerWidth - 320, Math.max(12, rangeRect.left)),
        }
      }
    }
    const rowEl = editorWrapRef.current?.querySelector<HTMLElement>(`:scope > div > [data-be-row][data-id="${blockId}"]`)
    if (rowEl !== null && rowEl !== undefined) {
      const rect = rowEl.getBoundingClientRect()
      return {
        top: Math.min(window.innerHeight - 220, Math.max(12, rect.bottom + 6)),
        left: Math.min(window.innerWidth - 320, Math.max(12, rect.left)),
      }
    }
    const wrapRect = editorWrapRef.current?.getBoundingClientRect()
    return {
      top: Math.max(64, (wrapRect?.top ?? 120) + 28),
      left: Math.max(24, wrapRect?.left ?? 48),
    }
  }, [])

  const measureCaretOffset = useCallback((blockId: string): number | undefined => {
    const sel = typeof window !== 'undefined' ? window.getSelection() : null
    const rowEl = editorWrapRef.current?.querySelector<HTMLElement>(`:scope > div > [data-be-row][data-id="${blockId}"] > [data-be-text]`)
    if (sel === null || sel.rangeCount === 0 || rowEl === null || rowEl === undefined) return undefined
    const range = sel.getRangeAt(0)
    if (!rowEl.contains(range.startContainer)) return undefined
    const pre = range.cloneRange()
    pre.selectNodeContents(rowEl)
    pre.setEnd(range.startContainer, range.startOffset)
    return pre.toString().length
  }, [])

  const insertBlocksAfter = useCallback((blockId: string, inserted: readonly MarkdownBlock[]): void => {
    const cur = valueRef.current
    const idx = cur.findIndex(item => item.id === blockId)
    if (idx < 0) { edit([...cur, ...inserted]); return }
    edit([...cur.slice(0, idx + 1), ...inserted, ...cur.slice(idx + 1)])
  }, [edit])

  const replaceBlockWith = useCallback((blockId: string, inserted: readonly MarkdownBlock[]): void => {
    const cur = valueRef.current
    const idx = cur.findIndex(item => item.id === blockId)
    if (idx < 0) { edit([...cur, ...inserted]); return }
    edit([...cur.slice(0, idx), ...inserted, ...cur.slice(idx + 1)])
  }, [edit])

  const appendInlineToBlock = useCallback((
    blockId: string,
    stripped: string,
    token: string,
    opts?: { readonly caretOffset?: number; readonly replaceRaw?: string },
  ): void => {
    const cur = valueRef.current
    const updated = cur.map((item) => {
      if (item.id !== blockId) return item
      if (opts?.replaceRaw !== undefined && item.text.includes(opts.replaceRaw)) {
        return { ...item, text: item.text.replace(opts.replaceRaw, token) }
      }
      if (opts?.caretOffset !== undefined && opts.caretOffset >= 0 && opts.caretOffset <= stripped.length) {
        const before = stripped.slice(0, opts.caretOffset)
        const after = stripped.slice(opts.caretOffset)
        const sepBefore = before !== '' && !before.endsWith(' ') && !token.startsWith(' ') ? ' ' : ''
        const sepAfter = after !== '' && !after.startsWith(' ') && !token.endsWith(' ') ? ' ' : ''
        return { ...item, text: `${before}${sepBefore}${token}${sepAfter}${after}` }
      }
      const prefix = stripped !== '' ? `${stripped.trimEnd()} ` : ''
      return { ...item, text: `${prefix}${token}` }
    })
    edit(updated)
    setInlineTool(null)
  }, [edit])

  const activeHeading = useMemo(() => {
    if (activeHeadingId === null) return null
    const found = value.find(b => b.id === activeHeadingId)
    if (found === undefined) return null
    if (found.type === 'h1' || found.type === 'h2' || found.type === 'h3') return found
    return null
  }, [activeHeadingId, value])

  const editorBlocks = useMemo(() => value.map(toEditorViewBlock), [value])

  /** Blocks dropped on the left or right edge of another stand beside it, as columns. */
  const beside = {
    label: t('block.columns.beside'),
    make: (moved: readonly kit.Block[], target: kit.Block, side: 'left' | 'right'): kit.Block | null => {
      const markdown = (list: readonly kit.Block[]): string => serializeBlocks(fromEditorViewBlocks(list, valueRef.current)).trimEnd()
      if (moved.some(block => block.type === 'columns')) return null
      const held = target.type === 'columns' ? parseBlockPayload<{ cols: string[] }>(target.text, { cols: [] }).cols : [markdown([target])]
      if (held.length >= MAX_COLUMNS) return null
      const cols = side === 'left' ? [markdown(moved), ...held] : [...held, markdown(moved)]
      return { id: target.type === 'columns' ? target.id : newBlockId(), type: 'columns', text: JSON.stringify({ cols }) }
    },
  }

  const special = (block: { readonly id: string; readonly type: string; readonly text: string }): ReactNode => {
    if (block.type === 'table') {
      return (
        <LocalizedTableBlock
          text={block.text}
          t={t}
          readOnly={readOnly}
          people={people}
          docs={docs}
          onOpen={onOpen}
          onOpenFile={onOpenFile}
          onOpenTask={onOpenTask}
          onChangeText={(nextMarkdown) => { updateBlockText(block.id, nextMarkdown) }}
        />
      )
    }
    if (DIRECTIVE_SET.has(block.type) || RICH_BASIC_VIEW_SET.has(block.type)) {
      const canonical = valueRef.current.find(b => b.id === block.id) ?? (block as MarkdownBlock)
      return (
        <NotionSpecialBlock
          readOnly={readOnly}
          block={canonical}
          blocks={value}
          doc={doc}
          docs={docs}
          people={people}
          syncedBlocks={syncedBlocks}
          t={t}
          lang={lang}
          now={now}
          commands={commands}
          onOpen={onOpen}
          {...(onOpenFile === undefined ? {} : { onOpenFile })}
          {...(onOpenTask === undefined ? {} : { onOpenTask })}
          onUpdateBlock={updateBlockText}
          onUpdateBlockFields={updateBlockFields}
          onConvertBlock={convertBlock}
          onInsertAfter={insertBlocksAfter}
          onReplaceBlock={replaceBlockWith}
        />
      )
    }
    return renderInline(block.text, people, docs, onOpen, onOpenFile, onOpenTask)
  }

  const docReferenceChip = (
    kind: 'page' | 'wiki',
    label: string,
    linked: DocEntity | undefined,
  ): kit.InlineChipSpec => {
    const parsedIcon = parseDocIcon(linked?.icon)
    return {
      kind,
      label,
      ...(parsedIcon?.kind === 'emoji' ? { iconEmoji: parsedIcon.value } : {}),
      ...(parsedIcon?.kind === 'image' ? { iconImage: parsedIcon.src } : {}),
      ...(parsedIcon?.kind === 'lucide' && parsedIcon.hex ? { iconColor: parsedIcon.hex } : {}),
    }
  }

  const [linkFavicons, setLinkFavicons] = useState<Readonly<Record<string, string>>>({})

  const renderInlineChip = useCallback((token: kit.InlineRefToken): kit.InlineChipSpec => {
    switch (token.kind) {
      case 'mention': {
        const targetId = token.entityId ?? token.target
        const person = people.find(candidate => candidate.id === targetId)
        const emptyRawLabel = token.raw.startsWith('[](')
        const label = person?.name ?? (emptyRawLabel ? formatUiPrimitiveText('gone.person') : token.label || formatUiPrimitiveText('gone.person'))
        const avatarKind = person?.kind ?? (token.entityKind === 'agent' || targetId.startsWith('agent-') ? 'agent' : 'human')
        return {
          kind: 'mention',
          label,
          accent: avatarKind === 'agent',
          avatarKind,
          avatarSeed: person?.name ?? label,
        }
      }
      case 'file': {
        const targetId = token.entityId ?? token.target
        return { kind: 'file', label: files.find(file => file.id === targetId)?.name || token.label, title: targetId }
      }
      case 'page': {
        const targetId = token.entityId ?? token.target
        const linked = docs.find(candidate => candidate.id === targetId)
        // A link to a page follows its name; the stored text is the fallback once the page is gone.
        return docReferenceChip('page', linked?.title || token.label || targetId, linked)
      }
      case 'wiki': {
        const needle = token.target.trim().toLowerCase()
        const linked = docs.find(candidate => candidate.trashed !== true && (candidate.id === token.target || candidate.title.trim().toLowerCase() === needle))
        return docReferenceChip('wiki', token.label, linked)
      }
      case 'task':
        return { kind: 'task', label: tasks.find(task => task.id === (token.entityId ?? token.target))?.title || token.label }
      case 'date':
        return { kind: 'date', label: token.label || token.target }
      case 'entity':
        return { kind: 'entity', label: token.label || `${token.entityKind ?? 'entity'}:${token.entityId ?? token.target}`, title: token.target }
      case 'link': {
        let iconImage = linkFavicons[token.target]
        if (iconImage === undefined && /^https?:\/\//iu.test(token.target)) {
          try { iconImage = `${new URL(token.target).origin}/favicon.ico` } catch (_urlErr) { /* ignore */ }
        }
        return {
          kind: 'link',
          label: token.label,
          href: token.target,
          ...(iconImage === undefined ? {} : { iconImage }),
        }
      }
    }
  }, [people, docs, tasks, files, linkFavicons])

  const entitySurface = useEntitySurface()
  const onClickRef = useCallback((token: kit.InlineRefToken): void => {
    const targetId = token.entityId ?? token.target
    switch (token.kind) {
      case 'page':
      case 'wiki':
        onOpen(targetId)
        break
      case 'file':
        if (onOpenFile !== undefined) onOpenFile(targetId)
        else entitySurface?.open?.({ kind: 'file', id: targetId, spaceId: token.spaceId, anchor: token.anchor, label: token.label }, 'peek')
        break
      case 'task':
        if (onOpenTask !== undefined) onOpenTask(targetId)
        else entitySurface?.open?.({ kind: 'task', id: targetId, spaceId: token.spaceId, anchor: token.anchor, label: token.label }, 'peek')
        break
      case 'mention':
        entitySurface?.open?.({ kind: token.entityKind ?? 'person', id: targetId, spaceId: token.spaceId, anchor: token.anchor, label: token.label }, 'peek')
        break
      case 'entity':
        entitySurface?.open?.({ kind: token.entityKind ?? 'entity', id: targetId, spaceId: token.spaceId, anchor: token.anchor, label: token.label }, 'peek')
        break
      case 'date':
      case 'link':
        break
    }
  }, [onOpen, onOpenFile, onOpenTask, entitySurface])

  const wikilinkItems = useMemo(
    () => docs.filter(item => item.trashed !== true && item.id !== doc.id).map(item => ({ id: item.id, title: item.title, kind: item.kind })),
    [docs, doc.id],
  )
  const mentionItems = useMemo(
    () => people.map(item => ({ id: item.id, name: item.name, kind: item.kind })),
    [people],
  )

  // Canonical `orsus://<kind>/<id>` links emitted by the `@` mention & object picker.
  const objects = useMemo<readonly kit.EditorObjectItem[]>(() => {
    const todayIso = isoDay(now)
    const tomorrowIso = isoDay(addDays(now, 1))
    const nextWeekIso = isoDay(addDays(now, 7))
    return [
      ...people.map((person): kit.EditorObjectItem => ({
        id: person.id,
        kind: 'person',
        label: person.name,
        subtitle: person.kind === 'agent' ? t('person.agent') : undefined,
        markdown: `[${person.name}](orsus://${person.kind === 'agent' ? 'agent' : 'person'}/${person.id})`,
        icon: <PersonAvatar id={person.id} name={person.name} kind={person.kind} avatar={person.avatar} size={16} presence />,
      })),
      ...docs
        .filter(item => item.trashed !== true && item.id !== doc.id)
        .map((item): kit.EditorObjectItem => ({
          id: item.id,
          kind: 'page',
          label: item.title,
          markdown: `[${item.title}](orsus://${item.kind === 'db' ? 'db' : 'doc'}/${item.id})`,
          icon: docIcon(item, 14),
        })),
      ...tasks
        .filter(task => task.trashed !== true)
        .map((task): kit.EditorObjectItem => ({
          id: task.id,
          kind: 'task',
          label: task.title,
          subtitle: task.id,
          markdown: `[${task.title}](orsus://task/${task.id})`,
          icon: <I icon={CheckSquare} size={14} />,
        })),
      ...files
        .filter(file => file.trashed !== true && file.kind !== 'folder')
        .map((file): kit.EditorObjectItem => ({
          id: file.id,
          kind: 'file',
          label: file.name,
          markdown: `[${file.name}](orsus://file/${file.id})`,
          icon: <FileTypeIcon path={file.name} size={14} />,
        })),
      {
        id: todayIso,
        kind: 'date',
        label: t('picker.today'),
        subtitle: todayIso,
        markdown: `[${todayIso}](date:${todayIso})`,
        icon: <I icon={CalendarDays} size={14} />,
      },
      {
        id: tomorrowIso,
        kind: 'date',
        label: t('picker.tomorrow'),
        subtitle: tomorrowIso,
        markdown: `[${tomorrowIso}](date:${tomorrowIso})`,
        icon: <I icon={CalendarDays} size={14} />,
      },
      {
        id: nextWeekIso,
        kind: 'date',
        label: t('picker.nextWeek'),
        subtitle: nextWeekIso,
        markdown: `[${nextWeekIso}](date:${nextWeekIso})`,
        icon: <I icon={CalendarDays} size={14} />,
      },
    ]
  }, [people, docs, doc.id, tasks, files, now, t])

  const objectLabels = useMemo<kit.ObjectPickerLabels>(() => ({
    people: t('picker.people'),
    pages: t('picker.pages'),
    tasks: t('picker.tasks'),
    files: t('picker.files'),
    dates: t('picker.dates'),
    empty: t('picker.empty'),
  }), [t])

  const formatLabels = useMemo(() => ({
    bold: t('format.bold', { keys: keyHint('⌘B') }),
    italic: t('format.italic', { keys: keyHint('⌘I') }),
    strike: t('format.strike'),
    code: t('format.code', { keys: keyHint('⌘E') }),
    link: t('format.link', { keys: keyHint('⌘K') }),
    comment: t('format.comment'),
  }), [t])

  const slashSectionLabels = useMemo<kit.SlashSectionLabels>(() => ({
    basic: t('slash.sec.basic'),
    media: t('slash.sec.media'),
    database: t('slash.sec.database'),
    advanced: t('slash.sec.advanced'),
  }), [t])

  const slashItems = useMemo<kit.SlashItem[]>(() => {
    const insertSpecialAt = (
      index: number,
      id: string,
      stripped: string,
      type: MarkdownBlock['type'],
      initialText: string,
      extra?: Partial<MarkdownBlock>,
    ): string => {
      const curList = valueRef.current
      const cur = curList[index]
      const tail: MarkdownBlock = { id: newBlockId(), type: 'p', text: '' }
      if (stripped.trim() === '' || cur === undefined) {
        edit([...curList.slice(0, index), { id, type, text: initialText, ...extra }, tail, ...curList.slice(index + 1)])
        focusBlock(id)
        return id
      }
      const nbId = newBlockId()
      edit([...curList.slice(0, index), { ...cur, text: stripped }, { id: nbId, type, text: initialText, ...extra }, tail, ...curList.slice(index + 1)])
      focusBlock(nbId)
      return nbId
    }

    return [
      // Basic Blocks
      { type: 'p', section: 'basic', icon: Type, labelKey: 'kText', description: t('slash.desc.p'), keywords: ['text', 'paragraph', 'plain', '文本', '段落'] },
      { type: 'h1', section: 'basic', icon: Heading1, labelKey: 'kHeading1', md: '#', description: t('slash.desc.h1'), keywords: ['heading 1', 'h1', 'title', '标题 1', '一级标题'] },
      { type: 'h2', section: 'basic', icon: Heading2, labelKey: 'kHeading2', md: '##', description: t('slash.desc.h2'), keywords: ['heading 2', 'h2', 'subtitle', '标题 2', '二级标题'] },
      { type: 'h3', section: 'basic', icon: Heading3, labelKey: 'kHeading3', md: '###', description: t('slash.desc.h3'), keywords: ['heading 3', 'h3', '标题 3', '三级标题'] },
      { type: 'h4', section: 'basic', icon: Heading4, label: t('slash.h4'), md: '####', description: t('slash.desc.h4'), keywords: ['heading 4', 'h4', '标题 4', '四级标题'] },
      { type: 'bullet', section: 'basic', icon: List, labelKey: 'kBulletedList', md: '-', description: t('slash.desc.bullet'), keywords: ['bullet list', 'unordered', '项目符号列表', '无序列表'] },
      { type: 'num', section: 'basic', icon: ListOrdered, labelKey: 'kNumberedList', md: '1.', description: t('slash.desc.num'), keywords: ['numbered list', 'ordered', '有序列表', '编号列表'] },
      { type: 'todo', section: 'basic', icon: ListChecks, labelKey: 'kToDo', md: '[]', description: t('slash.desc.todo'), keywords: ['to-do', 'todo', 'checkbox', 'task list', '待办事项', '清单'] },
      {
        type: 'toggle',
        section: 'basic',
        icon: ListCollapse,
        labelKey: 'kToggle',
        description: t('slash.desc.toggle'),
        keywords: ['toggle list', 'collapse', '折叠列表', '展开'],
        onSelect: ({ id, index, stripped }) => {
          insertSpecialAt(index, id, stripped, 'toggle', '', { body: '', open: true })
          return true
        },
      },
      {
        type: 'subpage',
        section: 'basic',
        icon: FilePlus2,
        label: t('slash.subpage'),
        description: t('slash.desc.subpage'),
        keywords: ['page', 'subpage', 'sub-page', 'child page', '子页面', '新建页面'],
        onSelect: ({ id, index, stripped }) => {
          const title = t('title.untitled')
          const blockId = insertSpecialAt(index, id, stripped, 'subpage', JSON.stringify({ pageId: '', title }))
          void commands.run('createDoc', { title, parent: doc.id, kind: 'page' }).then((res) => {
            if (res.ok) {
              const newId = (res.value as { readonly id?: string } | null)?.id
              if (newId) {
                updateBlockText(blockId, JSON.stringify({ pageId: newId, title }))
                onOpen(newId)
              }
            } else {
              report?.(res)
            }
          })
          return true
        },
      },
      {
        type: 'callout',
        section: 'basic',
        icon: Info,
        labelKey: 'kCallout',
        description: t('slash.desc.callout'),
        keywords: ['callout', 'note', 'alert', 'info', '标注', '提示'],
        onSelect: ({ id, index, stripped }) => {
          insertSpecialAt(index, id, stripped, 'callout', '', { tone: 'note', icon: '💡' })
          return true
        },
      },
      { type: 'quote', section: 'basic', icon: Quote, labelKey: 'kQuote', md: '>', description: t('slash.desc.quote'), keywords: ['quote', 'blockquote', '引用'] },
      {
        type: 'table',
        section: 'basic',
        icon: Table2,
        label: t('slash.table'),
        md: '| |',
        description: t('slash.desc.table'),
        keywords: ['simple table', 'table', 'grid', '表格'],
        initial: `| ${t('table.col', { n: 1 })} | ${t('table.col', { n: 2 })} |\n| --- | --- |\n|  |  |`,
      },
      { type: 'divider', section: 'basic', icon: Minus, labelKey: 'kDivider', md: '---', description: t('slash.desc.divider'), keywords: ['divider', 'hr', 'line', '分隔线'] },
      { type: 'page_link', section: 'basic', icon: Link2, label: t('slash.page_link'), description: t('slash.desc.page_link'), keywords: ['link to page', 'page link', '链接到页面', '页面链接'], initial: JSON.stringify({ pageId: '', title: '' }) },

      // Media & Embeds
      { type: 'image', section: 'media', icon: Image, label: t('slash.image'), description: t('slash.desc.image'), keywords: ['image', 'photo', 'picture', 'img', '图片', '照片'], initial: JSON.stringify({ url: '', caption: '' }) },
      { type: 'video', section: 'media', icon: Film, label: t('slash.video'), description: t('slash.desc.video'), keywords: ['video', 'youtube', 'bilibili', 'vimeo', 'loom', '视频'], initial: JSON.stringify({ url: '', caption: '' }) },
      { type: 'audio', section: 'media', icon: Music, label: t('slash.audio'), description: t('slash.desc.audio'), keywords: ['audio', 'podcast', 'music', 'mp3', '音频'], initial: JSON.stringify({ url: '', title: '' }) },
      {
        type: 'code',
        section: 'media',
        icon: Code2,
        labelKey: 'kCodeBlock',
        md: '```',
        description: t('slash.desc.code'),
        keywords: ['code block', 'snippet', 'shiki', '代码', '代码块'],
        onSelect: ({ id, index, stripped }) => {
          insertSpecialAt(index, id, stripped, 'code', '', { lang: 'typescript' })
          return true
        },
      },
      { type: 'file', section: 'media', icon: File, label: t('slash.fileBlock'), description: t('slash.desc.file'), keywords: ['file', 'attachment', 'pdf', 'embed', '文件', '附件'], initial: JSON.stringify({ name: '', url: '', size: '', mime: '', displayMode: 'card' }) },
      { type: 'bookmark', section: 'media', icon: Bookmark, label: t('slash.bookmark'), description: t('slash.desc.bookmark'), keywords: ['web bookmark', 'bookmark', 'link card', 'preview', '网页书签', '书签'], initial: JSON.stringify({ url: '', title: '', description: '', displayMode: 'bookmark' }) },
      { type: 'embed', section: 'media', icon: Globe, label: t('slash.embed'), description: t('slash.desc.embed'), keywords: ['embed', 'iframe', 'figma', 'miro', 'excalidraw', 'google drive', 'onedrive', 'codepen', 'pdf', 'maps', 'loom', '嵌入'], initial: JSON.stringify({ url: '', caption: '' }) },

      // Database Blocks
      {
        type: 'inline_db',
        section: 'database',
        icon: Database,
        label: t('slash.inline_db'),
        description: t('slash.desc.inline_db'),
        keywords: ['database', 'inline database', 'table view', '数据库', '嵌入式数据库'],
        onSelect: ({ id, index, stripped }) => {
          const blockId = insertSpecialAt(index, id, stripped, 'inline_db', JSON.stringify({ dbId: '', viewKind: 'table' }))
          void commands.run('createDoc', { title: `${doc.title} · ${t('starter.db')}`, parent: doc.id, kind: 'db' }).then((res) => {
            if (res.ok) {
              const dbId = (res.value as { readonly id?: string } | null)?.id
              if (dbId) updateBlockText(blockId, JSON.stringify({ dbId, viewKind: 'table' }))
            } else {
              report?.(res)
            }
          })
          return true
        },
      },
      {
        type: 'linked_db',
        section: 'database',
        icon: FolderKanban,
        label: t('slash.linked_db'),
        description: t('slash.desc.linked_db'),
        keywords: ['linked database', 'linked view of database', 'database view', '关联数据库', '关联数据库视图'],
        initial: JSON.stringify({ dbId: '', viewKind: 'table' }),
      },

      // Advanced Blocks, AI Presets & Inline Object Pickers
      { type: 'toc', section: 'advanced', icon: LayoutList, label: t('slash.toc'), description: t('slash.desc.toc'), keywords: ['table of contents', 'toc', 'outline', '目录'], initial: '{}' },
      { type: 'math', section: 'advanced', icon: Sigma, label: t('slash.math'), md: '$$', description: t('slash.desc.math'), keywords: ['equation', 'math', 'latex', 'katex', 'formula', '公式', '数学公式'], initial: JSON.stringify({ tex: 'E = mc^2' }) },
      { type: 'mermaid', section: 'advanced', icon: GitBranch, label: t('slash.mermaid'), description: t('slash.desc.mermaid'), keywords: ['mermaid', 'diagram', 'flowchart', 'sequence', '图表', '流程图'], initial: JSON.stringify({ code: 'graph TD\n  A[Start] --> B[Ship]', mode: 'split' }) },
      { type: 'button', section: 'advanced', icon: MousePointerClick, label: t('slash.button'), description: t('slash.desc.button'), keywords: ['action button', 'button', 'automation', 'template', '按钮', '快捷按钮'], initial: JSON.stringify({ label: t('block.button.defaultLabel'), action: 'add_block', payload: '', targetId: '' }) },
      { type: 'breadcrumbs', section: 'advanced', icon: ChevronRight, label: t('slash.breadcrumbs'), description: t('slash.desc.breadcrumbs'), keywords: ['breadcrumbs', 'path', 'navigation', '路径栏', '面包屑'], initial: '{}' },
      { type: 'tabs', section: 'advanced', icon: Columns2, label: t('slash.tabs'), description: t('slash.desc.tabs'), keywords: ['tabs', 'tabbed', '选项卡', '标签页'], initial: JSON.stringify({ active: 0, tabs: [{ id: 't1', title: `${t('block.tabs.tab')} 1`, body: '' }, { id: 't2', title: `${t('block.tabs.tab')} 2`, body: '' }] }) },
      { type: 'synced', section: 'advanced', icon: RefreshCw, label: t('slash.synced'), description: t('slash.desc.synced'), keywords: ['synced block', 'sync', 'mirror', '同步区块', '同步块'], initial: JSON.stringify({ syncId: `sync-${Date.now().toString(36)}`, text: '' }) },
      { type: 'toggle_h1', section: 'advanced', icon: Heading1, label: t('slash.toggle_h1'), description: t('slash.desc.toggle_h'), keywords: ['toggle heading 1', 'toggle h1', 'collapsible heading 1', '折叠一级标题', '折叠标题 1'], initial: JSON.stringify({ title: '', body: '', open: true }) },
      { type: 'toggle_h2', section: 'advanced', icon: Heading2, label: t('slash.toggle_h2'), description: t('slash.desc.toggle_h'), keywords: ['toggle heading 2', 'toggle h2', 'collapsible heading 2', '折叠二级标题', '折叠标题 2'], initial: JSON.stringify({ title: '', body: '', open: true }) },
      { type: 'toggle_h3', section: 'advanced', icon: Heading3, label: t('slash.toggle_h3'), description: t('slash.desc.toggle_h'), keywords: ['toggle heading 3', 'toggle h3', 'collapsible heading 3', '折叠三级标题', '折叠标题 3'], initial: JSON.stringify({ title: '', body: '', open: true }) },
      { type: 'columns', section: 'advanced', icon: Columns2, label: t('slash.columns'), description: t('slash.desc.columns'), keywords: ['2 columns', '3 columns', '4 columns', '5 columns', 'columns', 'layout', '多栏布局', '两栏', '三栏'], initial: JSON.stringify({ cols: ['', ''] }) },
      { type: 'ai_block', section: 'advanced', icon: Sparkles, label: t('slash.ai_block'), description: t('slash.desc.ai_block'), keywords: ['ai assist', 'ai block', 'custom ai', 'generate', 'summarize', 'ai 生成', 'ai 助手'], initial: JSON.stringify({ preset: 'custom', prompt: '', output: '' }) },
      {
        type: 'ai_meeting',
        section: 'advanced',
        icon: Sparkles,
        label: t('block.ai.preset.meeting_notes'),
        description: t('slash.desc.ai_block'),
        keywords: ['ai meeting notes', 'meeting notes', 'ai 会议记录', '会议纪要'],
        onSelect: ({ id, index, stripped }) => {
          insertSpecialAt(index, id, stripped, 'ai_block', JSON.stringify({ preset: 'meeting_notes', prompt: '', output: '' }))
          return true
        },
      },
      {
        type: 'ai_summary',
        section: 'advanced',
        icon: Sparkles,
        label: t('block.ai.preset.summary'),
        description: t('slash.desc.ai_block'),
        keywords: ['ai summary', 'summarize', 'ai 摘要', '摘要'],
        onSelect: ({ id, index, stripped }) => {
          insertSpecialAt(index, id, stripped, 'ai_block', JSON.stringify({ preset: 'summary', prompt: '', output: '' }))
          return true
        },
      },
      {
        type: 'ai_actions',
        section: 'advanced',
        icon: Sparkles,
        label: t('block.ai.preset.action_items'),
        description: t('slash.desc.ai_block'),
        keywords: ['ai action items', 'action items', 'todo', 'ai 待办提取', '待办'],
        onSelect: ({ id, index, stripped }) => {
          insertSpecialAt(index, id, stripped, 'ai_block', JSON.stringify({ preset: 'action_items', prompt: '', output: '' }))
          return true
        },
      },
      { type: 'mention', section: 'advanced', icon: AtSign, label: t('slash.mention'), md: '@', pickerKind: 'all', keywords: ['mention', 'person', 'agent', '提及', '成员'] },
      { type: 'page', section: 'advanced', icon: FileText, label: t('slash.page'), md: '[[', pickerKind: 'page', keywords: ['mention page', 'link page', '链接页面'] },
      { type: 'task', section: 'advanced', icon: CheckSquare, label: t('slash.task'), pickerKind: 'task', keywords: ['mention task', 'link task', '链接任务'] },
      { type: 'file_ref', section: 'advanced', icon: Paperclip, label: t('slash.file'), pickerKind: 'file', keywords: ['mention file', 'link file', '链接文件'] },
      { type: 'date', section: 'advanced', icon: CalendarDays, label: t('slash.date'), pickerKind: 'date', keywords: ['date', 'today', 'tomorrow', '插入日期', '日期'] },
      {
        type: 'reminder',
        section: 'advanced',
        icon: CalendarDays,
        label: t('slash.reminder'),
        description: t('slash.desc.reminder'),
        keywords: ['date', 'date picker', 'calendar', '日期', '日期选择'],
        onSelect: ({ id, stripped, block }) => {
          setDateDraft(isoDay(now))
          const caretOffset = slashStart(measureCaretOffset(id), block.text, stripped)
          updateBlockText(id, stripped)
          setInlineTool({
            kind: 'reminder',
            blockId: id,
            stripped,
            ...(caretOffset === undefined ? {} : { caretOffset }),
            anchor: measureBlockAnchor(id),
          })
          return true
        },
      },
      {
        type: 'emoji',
        section: 'advanced',
        icon: Smile,
        label: t('slash.emoji'),
        description: t('slash.desc.emoji'),
        keywords: ['emoji', 'smiley', 'icon', '表情', '图标'],
        onSelect: ({ id, stripped, block }) => {
          setEmojiSearch('')
          const caretOffset = slashStart(measureCaretOffset(id), block.text, stripped)
          updateBlockText(id, stripped)
          setInlineTool({
            kind: 'emoji',
            blockId: id,
            stripped,
            ...(caretOffset === undefined ? {} : { caretOffset }),
            anchor: measureBlockAnchor(id),
          })
          return true
        },
      },
      {
        type: 'inline_math',
        section: 'advanced',
        icon: Sigma,
        label: t('slash.inline_math'),
        description: t('slash.desc.inline_math'),
        keywords: ['inline equation', 'inline math', 'katex', 'latex', '行内公式'],
        onSelect: ({ id, stripped, block }) => {
          setMathDraft('E = mc^2')
          const caretOffset = slashStart(measureCaretOffset(id), block.text, stripped)
          updateBlockText(id, stripped)
          setInlineTool({
            kind: 'inline_math',
            blockId: id,
            stripped,
            ...(caretOffset === undefined ? {} : { caretOffset }),
            anchor: measureBlockAnchor(id),
          })
          return true
        },
      },
    ]
  }, [commands, doc.id, doc.title, edit, focusBlock, measureBlockAnchor, measureCaretOffset, onOpen, now, t, updateBlockText])

  const projectOptions = useMemo(() => [
    { id: '', label: t('prop.empty') },
    ...projects.filter(item => item.status !== 'trashed').map(({ id, name }) => ({ id, label: name })),
  ], [projects, t])
  const goalOptions = useMemo(() => [
    { id: '', label: t('prop.empty') },
    ...goals.filter(item => item.trashed !== true).map(({ id, title }) => ({ id, label: title })),
  ], [goals, t])

  const pickerPeople = useMemo(() => pickerItems(people), [people])

  const filteredInlineEmojis = useMemo(() => searchEmojiCatalog(emojiSearch, 48), [emojiSearch])

  const hasProps = doc.status !== undefined || doc.project !== undefined || doc.goal !== undefined
    || doc.owner !== undefined || doc.shares.length > 0
  // A grid that was shown stays for this visit, so clearing the last property does not move the page.
  useEffect(() => { if (hasProps) setAddingProps(true) }, [doc.id, hasProps])
  const createdDate = doc.created === undefined ? null : new Intl.DateTimeFormat(lang, { month: 'short', day: 'numeric' }).format(doc.created)
  const rows: readonly ReactNode[] = [
    <PropertyRow key="owner" label={t('prop.owner')}>
      <PersonPicker
        presence
        people={pickerPeople}
        value={ownerId ?? null}
        allowUnassigned
        unassignedLabel={t('prop.empty')}
        ariaLabel={t('prop.owner')}
        agentBadgeLabel={t('person.agent')}
        onChange={(nextOwner) => {
          void commands.run('setDocMeta', { id: doc.id, owner: nextOwner === null || nextOwner === '' ? null : nextOwner }).then((res) => {
            if (!res.ok) report?.(res)
          })
        }}
        trigger={tp => (
          <button
            ref={tp.ref}
            type="button"
            className={`${css.dbTagTrigger} ${css.propTrigger}`}
            disabled={readOnly}
            aria-label={t('prop.owner')}
            aria-haspopup="listbox"
            aria-expanded={tp.open}
            onClick={tp.onClick}
          >
            {owner === undefined ? <span className={css.dim}>{t('prop.empty')}</span> : personChip(owner, 18)}
          </button>
        )}
      />
    </PropertyRow>,
    <InlineProperty key="status" readOnly={readOnly} kind="select" label={t('prop.status')} value={doc.status ?? null}
      onChange={(next) => {
        void commands.run('setDocMeta', { id: doc.id, status: next === '' ? null : next }).then((res) => {
          if (!res.ok) report?.(res)
        })
      }}
      options={[
        { id: '', label: t('prop.status.unset') },
        { id: 'draft', label: t('prop.status.draft') },
        { id: 'active', label: t('prop.status.active') },
        { id: 'todo', label: t('prop.status.todo') },
        { id: 'progress', label: t('prop.status.progress') },
        { id: 'done', label: t('prop.status.done') },
        { id: 'archived', label: t('prop.status.archived') },
      ]}
      display={statusBadge(t, doc.status)} />,
    <InlineProperty key="project" readOnly={readOnly} kind="select" label={t('prop.project')} value={doc.project ?? null}
      onChange={(next) => {
        void commands.run('setDocMeta', { id: doc.id, project: next === '' ? null : next }).then((res) => {
          if (!res.ok) report?.(res)
        })
      }}
      options={projectOptions}
      display={doc.project === undefined ? <span className={css.dim}>{t('prop.empty')}</span> : <span className={css.row}><Rocket size={14} /><span>{projects.find(item => item.id === doc.project)?.name ?? doc.project}</span></span>} />,
    <InlineProperty key="goal" readOnly={readOnly} kind="select" label={t('prop.goal')} value={doc.goal ?? null}
      onChange={(next) => {
        void commands.run('setDocMeta', { id: doc.id, goal: next === '' ? null : next }).then((res) => {
          if (!res.ok) report?.(res)
        })
      }}
      options={goalOptions}
      display={doc.goal === undefined ? <span className={css.dim}>{t('prop.empty')}</span> : <span className={css.row}><Target size={14} /><span>{goals.find(item => item.id === doc.goal)?.title ?? doc.goal}</span></span>} />,
    <PropertyRow key="agents" label={t('prop.agents')} {...readOnly ? {} : { onClick: () => { commands.openDialog('share') } }}>
      {doc.shares.length === 0 ? <span className={css.dim}>{t('prop.empty')}</span> : <span className={css.row}>{doc.shares.map((share) => {
        const person = personOf(people, share.who)
        return <span key={share.who} className={css.row}>{personAvatar(person, 18)}<span>{person.name}</span>
          <Badge>{t(share.role === 'edit' ? 'role.edit' : 'role.view')}</Badge></span>
      })}</span>}
    </PropertyRow>,
    <PropertyRow key="created" label={t('prop.created')}>
      {creator === undefined && createdDate === null ? <span className={css.dim}>{t('prop.empty')}</span>
        : creator !== undefined && createdDate !== null ? <span className={css.row}>{personAvatar(creator, 18)}<span className={css.dim}>{`${creator.name} · ${createdDate}`}</span></span>
          : creator !== undefined ? personChip(creator)
            : <span className={css.dim}>{createdDate}</span>}
    </PropertyRow>,
    <PropertyRow key="updated" label={t('prop.updated')}><span className={css.dim}>{t('prop.updated.text', { when: ago(lang, doc.updated, now) })}</span></PropertyRow>,
  ]

  const headings = value.flatMap((b) => {
    if (b.type === 'h1' || b.type === 'h2' || b.type === 'h3' || b.type === 'h4') {
      return [{ id: b.id, level: Number(b.type.slice(1)), text: b.text }]
    }
    if (b.type === 'toggle_h1' || b.type === 'toggle_h2' || b.type === 'toggle_h3') {
      const parsed = parseBlockPayload<{ title: string }>(b.text, { title: '' })
      return [{ id: b.id, level: Number(b.type.slice(-1)), text: parsed.title }]
    }
    return []
  })
  const outlineRail = outlineOpen ? (
    <nav className={css.outline} aria-label={t('outline.title')}>
      <span className={css.outlineTitle}>{t('outline.title')}</span>
      {headings.length === 0 ? (
        <span className={css.caption}>{t('outline.empty')}</span>
      ) : headings.map(h => (
        <button
          key={h.id}
          type="button"
          className={`${css.outlineItem} ${css.trunc}`}
          style={{ paddingLeft: (h.level - 1) * 8 + 6 }}
          onClick={() => {
            editorWrapRef.current?.querySelector(`:scope > div > [data-be-row][data-id="${h.id}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
          }}
        >
          {h.text || t('title.untitled')}
        </button>
      ))}
    </nav>
  ) : null

  const startWith = (blocks: readonly (readonly ['h2' | 'p' | 'todo', string])[]): void => {
    edit(blocks.map(([type, text]) => ({ id: newBlockId(), type, text })))
  }

  const createSubpage = async (): Promise<void> => {
    const res = await commands.run('createDoc', { title: t('title.untitled'), parent: doc.id, kind: 'page' })
    if (res.ok) {
      const newId = (res.value as { readonly id?: string } | null)?.id
      if (newId !== undefined && newId !== '') onOpen(newId)
    } else {
      report?.(res)
    }
  }

  /** The one empty paragraph of a page without content. */
  const blank = value.length === 1 && value[0]?.type === 'p' && value[0].text === '' ? value[0] : undefined
  const drafter = people.find(person => person.kind === 'agent' && person.name.toLowerCase() === 'scout')
    ?? people.find(person => person.kind === 'agent')
  /** Ask the agent for a first version of this empty page; only this page is written. */
  const draft = async (agent: Person): Promise<void> => {
    const abort = new AbortController()
    draftAbort.current = abort
    setDraftState('busy')
    const result = await commands.askAi({
      preset: 'custom',
      prompt: t('empty.draft.prompt', { title: doc.title }),
      docId: doc.id,
      docTitle: doc.title,
      docBody: '',
      lang,
      signal: abort.signal,
      agentId: agent.id,
    })
    if (abort.signal.aborted) return
    if (!result.ok) {
      setDraftState(result.reason === 'unconfigured' ? 'unconfigured' : 'failed')
      return
    }
    setDraftState('idle')
    const current = valueRef.current
    // Text typed while the agent was working is kept; the draft follows it.
    const kept = current.length === 1 && current[0]?.type === 'p' && current[0].text === '' ? [] : current
    edit([...kept, ...toEditorBlocks(result.text).map(block => ({ ...block, id: newBlockId() }))])
  }

  return (
    <FindQuery.Provider value={findQuery}><div ref={pageRef} className={css.findScope}
      onKeyDown={(e) => {
        // Enter in the title goes on in the text below it.
        if (e.key !== 'Enter' || isComposingKey(e) || !(e.target instanceof HTMLElement) || e.target.tagName !== 'H1') return
        editorWrapRef.current?.querySelector<HTMLElement>('[contenteditable="true"], [contenteditable="plaintext-only"]')?.focus()
      }}>
      <FindBar root={pageRef} enabled={DESKTOP} onQuery={setFindQuery} t={t} />
      <SpaceDocHeader t={t} commands={commands} doc={doc} width="read" aside={outlineRail} readOnly={readOnly} nameFirst={blank !== undefined} {...report === undefined ? {} : { report }}
        {...hasProps || addingProps ? {} : {
          actions: <Button variant="ghost" size="xs" icon={<Plus size={14} />} onClick={() => { setAddingProps(true) }}>{t('props.add')}</Button>,
        }}>
        {hasProps || addingProps ? <><div className={css.props}>
          <PropertyGrid flush>{rows.slice(0, 3)}</PropertyGrid>
          <kit.Collapse open={propsOpen}><PropertyGrid flush>{rows.slice(3)}</PropertyGrid></kit.Collapse>
        </div>
        <Button variant="ghost" size="xs" className={css.more} onClick={() => { setPropsOpen(!propsOpen) }}>
          <I icon={propsOpen ? IconChevronDownOutlineRegular : IconChevronRightOutlineRegular} size={12} />
          {propsOpen ? t('props.hide') : t('props.more', { count: rows.length - 3 })}
        </Button>
        <div className={css.hrSoft} /></> : null}
        {draftState === 'idle' ? null : (
          <p className={css.caption} role={draftState === 'busy' ? 'status' : 'alert'}>
            {t(draftState === 'busy' ? 'empty.draft.busy' : draftState === 'failed' ? 'empty.draft.failed' : 'block.ai.unconfigured')}
          </p>
        )}
        {sourceMode ? (
          <textarea
            ref={sourceAreaRef}
            className={css.sourceArea}
            readOnly={readOnly}
            aria-label={t('mode.source')}
            value={rawText}
            onChange={(e) => { rawTextRef.current = e.target.value; editSource(e.target.value) }}
            onCompositionStart={() => { setComposing(true) }}
            onCompositionEnd={() => { setComposing(false) }}
            onBlur={() => { commands.blurEditor() }}
          />
        ) : (
          <div
            ref={editorWrapRef}
            className={css.blocks}
            data-comments-open={commentsOpen || undefined}
            // These run after the editor's own listeners, so the composed text is already queued when they end it.
            onCompositionStart={() => { setComposing(true) }}
            onCompositionEnd={() => { setComposing(false) }}
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget)) commands.blurEditor()
              else setComposing(false)
            }}
            onKeyDownCapture={(e) => {
              if (!(e.metaKey || e.ctrlKey) || e.altKey || isComposingKey(e)) return
              const key = e.key.toLowerCase()
              const direction = key === 'z' ? (e.shiftKey ? 'redo' : 'undo') : key === 'y' && e.ctrlKey ? 'redo' : null
              // A dialog portalled out of the page bubbles here too; its undo is not the page's.
              if (direction === null || !e.currentTarget.contains(e.target as Node) || ownsUndo(e.target)) return
              e.preventDefault()
              e.stopPropagation()
              step(direction)
            }}
            onClick={(e) => {
              const mathEl = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-inline-math]')
              const rowEl = mathEl?.closest<HTMLElement>('[data-be-row]')
              if (mathEl !== null && mathEl !== undefined && rowEl?.dataset.id !== undefined) {
                const tex = mathEl.dataset.inlineMath ?? ''
                if (tex !== '') {
                  e.stopPropagation()
                  const rect = mathEl.getBoundingClientRect()
                  setMathDraft(tex)
                  setInlineTool({
                    kind: 'inline_math',
                    blockId: rowEl.dataset.id,
                    stripped: valueRef.current.find(b => b.id === rowEl.dataset.id)?.text ?? '',
                    replaceRaw: `$${tex}$`,
                    anchor: {
                      top: Math.min(window.innerHeight - 200, Math.max(12, rect.bottom + 6)),
                      left: Math.min(window.innerWidth - 320, Math.max(12, rect.left)),
                    },
                  })
                }
              }
            }}
            onFocusCapture={(e) => {
              const row = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-be-row]')
              const type = row?.dataset.type
              if (row?.dataset.id !== undefined && (type === 'h1' || type === 'h2' || type === 'h3')) {
                setActiveHeadingId(row.dataset.id)
                const rect = row.getBoundingClientRect()
                setHeadingAnchor({
                  top: Math.max(8, rect.top - 30),
                  left: Math.min(window.innerWidth - 200, Math.max(12, rect.right - 160)),
                })
              } else {
                setActiveHeadingId(null)
                setHeadingAnchor(null)
              }
            }}
          >
            {activeHeading !== null && headingAnchor !== null && typeof document !== 'undefined' && createPortal(
              <div
                className={css.headingFloatingBar}
                data-floating-heading-bar=""
                style={{ top: headingAnchor.top, left: headingAnchor.left }}
              >
                <Button
                  variant="ghost"
                  size="xs"
                  icon={<ListCollapse size={14} />}
                  onMouseDown={(e) => { e.preventDefault() }}
                  onClick={() => {
                    const lvl = activeHeading.type.slice(1) as '1' | '2' | '3'
                    convertBlock(activeHeading.id, {
                      id: activeHeading.id,
                      type: `toggle_h${lvl}`,
                      text: JSON.stringify({ title: activeHeading.text, body: '', open: true }),
                    })
                    setHeadingAnchor(null)
                  }}
                >
                  {t('block.heading.turnIntoToggle')}
                </Button>
              </div>,
              document.body,
            )}

            {inlineTool !== null && typeof document !== 'undefined' && createPortal(
              <div
                className={css.inlineToolPopover}
                data-floating-inline-tool={inlineTool.kind}
                role="dialog"
                aria-label={t(`slash.${inlineTool.kind}`)}
                style={{ top: inlineTool.anchor.top, left: inlineTool.anchor.left }}
                onKeyDown={(e) => { if (e.key === 'Escape' && !isComposingKey(e)) { e.stopPropagation(); setInlineTool(null) } }}
              >
                <div className={css.inlineToolHead}>
                  <span className={css.name}>{t(`slash.${inlineTool.kind}`)}</span>
                  <span className={css.grow} />
                  <IconButton size="xs" icon={X} label={t('close')} onClick={() => { setInlineTool(null) }} />
                </div>
                {inlineTool.kind === 'emoji' && (
                  <>
                    <input
                      autoFocus
                      type="text"
                      className={css.nbInput}
                      value={emojiSearch}
                      placeholder={t('block.emoji.searchPh')}
                      aria-label={t('block.emoji.searchPh')}
                      onChange={(e) => { setEmojiSearch(e.target.value) }}
                    />
                    <div className={css.inlineEmojiGrid}>
                      {filteredInlineEmojis.map(entry => (
                        <button
                          key={entry.name}
                          type="button"
                          className={css.nbCalloutPickGlyph}
                          aria-label={entry.emoji}
                          title={`:${entry.name}:`}
                          onClick={() => {
                            appendInlineToBlock(
                              inlineTool.blockId,
                              inlineTool.stripped,
                              entry.emoji,
                              inlineTool.caretOffset === undefined ? undefined : { caretOffset: inlineTool.caretOffset },
                            )
                          }}
                        >
                          {entry.emoji}
                        </button>
                      ))}
                    </div>
                  </>
                )}
                {inlineTool.kind === 'reminder' && (
                  <div className={css.inlineToolRow}>
                    <input
                      autoFocus
                      type="date"
                      className={css.nbInput}
                      aria-label={t('block.reminder.date')}
                      value={dateDraft}
                      onChange={(e) => { setDateDraft(e.target.value) }}
                    />
                    <Button
                      variant="primary"
                      size="xs"
                      onClick={() => {
                        const d = dateDraft.trim() || isoDay(now)
                        appendInlineToBlock(
                          inlineTool.blockId,
                          inlineTool.stripped,
                          `[${d}](date:${d})`,
                          inlineTool.caretOffset === undefined ? undefined : { caretOffset: inlineTool.caretOffset },
                        )
                      }}
                    >
                      {t('block.apply')}
                    </Button>
                  </div>
                )}
                {inlineTool.kind === 'inline_math' && (
                  <div className={css.inlineMathPicker}>
                    <div className={css.inlineToolRow}>
                      <input
                        autoFocus
                        type="text"
                        className={css.nbInput}
                        aria-label={t('slash.inline_math')}
                        value={mathDraft}
                        placeholder={t('block.math.placeholder')}
                        onChange={(e) => { setMathDraft(e.target.value) }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !isComposingKey(e) && mathDraft.trim() !== '') {
                            e.preventDefault()
                            appendInlineToBlock(inlineTool.blockId, inlineTool.stripped, `$${mathDraft.trim()}$`, {
                              ...(inlineTool.caretOffset === undefined ? {} : { caretOffset: inlineTool.caretOffset }),
                              ...(inlineTool.replaceRaw === undefined ? {} : { replaceRaw: inlineTool.replaceRaw }),
                            })
                          }
                        }}
                      />
                      <Button
                        variant="primary"
                        size="xs"
                        disabled={mathDraft.trim() === ''}
                        onClick={() => {
                          appendInlineToBlock(inlineTool.blockId, inlineTool.stripped, `$${mathDraft.trim()}$`, {
                            ...(inlineTool.caretOffset === undefined ? {} : { caretOffset: inlineTool.caretOffset }),
                            ...(inlineTool.replaceRaw === undefined ? {} : { replaceRaw: inlineTool.replaceRaw }),
                          })
                        }}
                      >
                        {t('block.apply')}
                      </Button>
                    </div>
                    {mathDraft.trim() !== '' && (
                      <div className={css.inlineMathPreview}>{renderTexToReact(mathDraft.trim(), false)}</div>
                    )}
                  </div>
                )}
              </div>,
              document.body,
            )}

            <BlockEditor
              key={doc.id}
              flushRef={editorFlushRef}
              value={editorBlocks}
              readOnly={readOnly}
              onChange={editFromView}
              special={special}
              beside={beside}
              slashItems={slashItems}
              slashSectionLabels={slashSectionLabels}
              renderInlineChip={renderInlineChip}
              onClickRef={onClickRef}
              objects={objects}
              objectLabels={objectLabels}
              wikilinkItems={wikilinkItems}
              mentionItems={mentionItems}
              formatLabels={formatLabels}
              onPasteUrl={({ blockId, url, mode }) => {
              // BlockEditor already inserted `url` into `blockId` when the paste occurred.
                if (mode === 'url') {
                  const holder = valueRef.current.find(b => b.id === blockId)
                  const at = holder?.text.lastIndexOf(url) ?? -1
                  if (holder !== undefined && at >= 0) updateBlockText(blockId, `${holder.text.slice(0, at)}${markdownLink(url, url)}${holder.text.slice(at + url.length)}`)
                  return
                }
                const target = valueRef.current.find(b => b.id === blockId)
                const currentText = target?.text ?? ''
                const standalone = currentText.trim() === url
                const stripPastedUrl = (raw: string): string => {
                  const idx = raw.lastIndexOf(url)
                  if (idx < 0) return raw
                  return `${raw.slice(0, idx)}${raw.slice(idx + url.length)}`.replace(/ {2,}/gu, ' ').trim()
                }
                const unfurlPastedUrl = (
                  onMeta: (meta: NonNullable<Awaited<ReturnType<NonNullable<DocsController['unfurlUrl']>>>>) => void,
                ): void => {
                  if (typeof commands.unfurlUrl !== 'function') return
                  void commands.unfurlUrl(url).then((meta) => {
                    if (!meta) return
                    const favicon = meta.favicon
                    if (favicon !== undefined && favicon !== '') {
                      setLinkFavicons(prev => (prev[url] === favicon ? prev : { ...prev, [url]: favicon }))
                    }
                    onMeta(meta)
                  })
                }
                if (mode === 'mention' && !standalone && target !== undefined) {
                  let fallbackLabel = url
                  try { fallbackLabel = new URL(url).hostname.replace(/^www\./iu, '') } catch (_err) { /* keep url */ }
                  const idx = currentText.lastIndexOf(url)
                  const initialToken = markdownLink(fallbackLabel, url)
                  const nextText = idx >= 0
                    ? `${currentText.slice(0, idx)}${initialToken}${currentText.slice(idx + url.length)}`
                    : `${currentText} ${initialToken}`
                  updateBlockText(blockId, nextText)
                  unfurlPastedUrl((meta) => {
                    if (meta.title) {
                      const richToken = markdownLink(meta.title, url)
                      if (valueRef.current.find(b => b.id === blockId)?.text.includes(initialToken) === true) {
                        fillIn(blockId, block => ({ ...block, text: block.text.replace(initialToken, richToken) }))
                      }
                    }
                  })
                  return
                }
                if (mode === 'embed') {
                  const embedPayload = JSON.stringify({ url, caption: '' })
                  if (standalone) {
                    convertBlock(blockId, { id: blockId, type: 'embed', text: embedPayload })
                  } else {
                    updateBlockText(blockId, stripPastedUrl(currentText))
                    insertBlocksAfter(blockId, [{ id: newBlockId(), type: 'embed', text: embedPayload }])
                  }
                  return
                }
                const displayMode = mode === 'mention' ? 'mention' : mode === 'preview' ? 'preview' : 'bookmark'
                const targetBlockId = standalone ? blockId : newBlockId()
                const bookmarkPayload = JSON.stringify({ url, title: '', description: '', displayMode })
                if (standalone) {
                  convertBlock(blockId, { id: targetBlockId, type: 'bookmark', text: bookmarkPayload })
                } else {
                  updateBlockText(blockId, stripPastedUrl(currentText))
                  insertBlocksAfter(blockId, [{ id: targetBlockId, type: 'bookmark', text: bookmarkPayload }])
                }
                unfurlPastedUrl((meta) => {
                  const latest = valueRef.current.find(b => b.id === targetBlockId)
                  if (!latest || latest.type !== 'bookmark') return
                  const filled = JSON.stringify({
                    url,
                    title: meta.title || url,
                    description: meta.description,
                    ...(meta.image ? { image: meta.image } : {}),
                    ...(meta.favicon ? { favicon: meta.favicon } : {}),
                    ...(meta.siteName ? { siteName: meta.siteName } : {}),
                    displayMode,
                  })
                  // Only the unfilled card takes the data; a title typed meanwhile stays.
                  if (latest.text === bookmarkPayload) fillIn(targetBlockId, block => (block.text === bookmarkPayload ? { ...block, text: filled } : block))
                })
              }}
              onPasteBlocks={pastedBlocks}
              onFiles={addFiles}
              onCommentSelection={(range) => {
                commands.setAnchor(range)
                if (!commands.ui.getSnapshot().commentsOpen) commands.toggleComments()
              }}
              placeholder={t('editor.placeholder')}
              marks={marks}
              onMarkClick={() => { if (!commands.ui.getSnapshot().commentsOpen) commands.toggleComments() }}
              onRange={(range) => {
              // Moving into the comment field also drops the text selection; only a click in the page clears the quote.
                if (range !== null || editorWrapRef.current?.contains(document.activeElement) === true) commands.setAnchor(range)
              }}
            />
            <CommentCounts wrap={editorWrapRef} counts={commentCounts} t={t} onOpen={() => { if (!commands.ui.getSnapshot().commentsOpen) commands.toggleComments() }} />
            {!readOnly && draftState !== 'busy' && blank !== undefined ? (
              <div className={css.emptyStarters} role="group" aria-label={t('empty.starts')}>
                <span className={css.emptyStartersLabel}>{t('empty.starts')}</span>
                <div className={css.emptyStartersGrid}>
                  <Button variant="ghost" size="sm" icon={<FileText size={16} />} onClick={() => { startWith([['h2', t('empty.chip.discussion')], ['p', ''], ['h2', t('empty.chip.next')], ['todo', '']]) }}>{t('starter.meeting')}</Button>
                  <Button variant="ghost" size="sm" icon={<Rocket size={16} />} onClick={() => { edit(toEditorBlocks(t('tpl.body.brief')).map(block => ({ ...block, id: newBlockId() }))) }}>{t('starter.brief')}</Button>
                  <Button variant="ghost" size="sm" icon={<ListChecks size={16} />} onClick={() => { startWith([['todo', t('empty.chip.confirm')], ['todo', '']]) }}>{t('empty.chip.tasks')}</Button>
                  <Button variant="ghost" size="sm" icon={<Table2 size={16} />} onClick={() => {
                    slashItems.find(item => item.type === 'inline_db')?.onSelect?.({ id: blank.id, index: 0, stripped: '', block: blank })
                  }}>{t('starter.db')}</Button>
                  <Button variant="ghost" size="sm" icon={<FilePlus2 size={16} />} onClick={() => { commands.openDialog('templates', doc.parent) }}>{t('empty.chip.template')}</Button>
                  <Button variant="ghost" size="sm" icon={<Upload size={16} />} onClick={() => { commands.openDialog('importExport') }}>{t('empty.chip.import')}</Button>
                  {drafter === undefined ? null
                    : <Button variant="ghost" size="sm" icon={<IconAgentPresetOutlineRegular size={16} />} onClick={() => { void draft(drafter) }}>{t('empty.chip.draft', { name: drafter.name })}</Button>}
                </div>
              </div>
            ) : null}
            <div
              className={css.canvasTail}
              data-doc-tail=""
              onMouseDown={(e) => {
                e.preventDefault()
                const tail = editorWrapRef.current?.querySelector<HTMLElement>('[data-be-tail]')
                tail?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
              }}
            />
          </div>
        )}

        {subpages.length > 0 && (
          <section className={css.subpagesStrip} aria-label={t('subpages.title')}>
            <div className={css.subpagesHead}>
              <Button variant="ghost" size="xs"
                className={css.subpagesToggle}
                aria-expanded={subpagesOpen}
                onClick={() => { setSubpagesOpen(open => !open) }}
              >
                {subpagesOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                <span className={css.subpagesLabel}>{t('subpages.title')}</span>
                <Badge>{subpages.length}</Badge>
              </Button>
              {readOnly ? null : <Button variant="ghost" size="xs" icon={<Plus size={14} />} onClick={() => { void createSubpage() }}>
                {t('subpages.new')}
              </Button>}
            </div>
            {subpagesOpen && (
              <div className={css.subpagesGrid}>
                {subpages.map(child => (
                  <button
                    key={child.id}
                    type="button"
                    className={css.subpageCard}
                    onClick={() => { onOpen(child.id) }}
                  >
                    <span className={css.subpageIcon}>{docIcon(child, 16)}</span>
                    <span className={`${css.name} ${css.trunc} ${css.grow}`}>{child.title}</span>
                    {child.kind === 'db' && (
                      <Badge>{t('db.rowCount', { count: child.db?.rows.length ?? 0 })}</Badge>
                    )}
                  </button>
                ))}
              </div>
            )}
          </section>
        )}

        {backlinks.length === 0 ? null : <CollapsedSummary className={css.backlinks} pageKey="docs.backlinks" label={t('backlinks')} state={t('backlinks.count', { count: backlinks.length })}>
          {backlinks.map(link => <button key={link.id} type="button" className={css.backlink} onClick={() => { onOpen(link.id) }}>
            {docIcon(link, 14)}<span className={css.grow}>{link.title}</span><I icon={IconRightUpOutlineRegular} size={12} /></button>)}
        </CollapsedSummary>}
      </SpaceDocHeader>
    </div></FindQuery.Provider>
  )
}
