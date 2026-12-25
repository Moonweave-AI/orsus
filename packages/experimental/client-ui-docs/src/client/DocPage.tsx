/* oxlint-disable @stylistic/max-len -- one-line slash item descriptors and handlers keep DocPage readable */
/**
 * The open Space page: shared header chrome, properties, Notion-grade block/source editor (with rich toggle,
 * Shiki code, 6-tone callout, one-click heading-to-toggle conversion, canonical `orsus://` `@` picker,
 * interactive date/reminder, emoji, and inline KaTeX math pickers), collapsible Subpages strip for pages with
 * child documents, outline rail, and backlinks.
 * @module @moonweaveai/orsus-experimental-client-ui-docs/DocPage
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  AtSign, Bookmark, CalendarDays, CheckSquare, ChevronDown, ChevronRight, Code2, Columns2, Database, File,
  FilePlus2, FileText, Film, FolderKanban, GitBranch, Globe, Heading1, Heading2, Heading3, Heading4, Image, Info,
  LayoutList, Link2, List, ListChecks, ListCollapse, ListOrdered, Minus, MousePointerClick, Music, Paperclip,
  Plus, Quote, RefreshCw, Rocket, Sigma, Smile, Sparkles, Table2, Target, Type, Upload, X,
} from 'lucide-react'
import { keyHint,
  FileTypeIcon, IconAgentPresetOutlineRegular, IconChevronDownOutlineRegular, IconChevronRightOutlineRegular,
  IconRightUpOutlineRegular, kit, renderTexToReact, useEntitySurface, Button, isComposingKey,
} from '@moonweaveai/orsus-client-ui-primitives'
import { addDays } from './calendar.ts'
import { CommentCounts } from './CommentCounts.tsx'
import type { BodyState, DocsController, Outcome } from './controller.ts'
import type { DocsT } from './locales.ts'
import { DIRECTIVE_BLOCK_TYPES, newBlockId, parseBlockPayload, parseBlocks, placeAnchor, serializeBlocks, type Block as MarkdownBlock } from './markdown.ts'
import { NotionSpecialBlock } from './NotionBlocks.tsx'
import { ago, personOf, pickerItems } from './people.ts'
import { renderInline, TableBlock } from './Rich.tsx'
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
  return next.map((raw) => {
    const prevBlock = prevById.get(raw.id)
    const rawType = raw.type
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
      ...(raw.lang === undefined ? (prevBlock?.lang !== undefined && mappedType === 'code' ? { lang: prevBlock.lang } : {}) : { lang: raw.lang }),
      ...(raw.tone === undefined ? (prevBlock?.tone !== undefined && mappedType === 'callout' ? { tone: prevBlock.tone } : {}) : { tone: raw.tone }),
      ...(prevBlock?.icon !== undefined && mappedType === 'callout' ? { icon: prevBlock.icon } : {}),
      ...(prevBlock?.agent !== undefined && mappedType === 'callout' ? { agent: prevBlock.agent } : {}),
      ...(prevBlock?.body !== undefined && mappedType === 'toggle' ? { body: prevBlock.body } : {}),
      ...(prevBlock?.open !== undefined && mappedType === 'toggle' ? { open: prevBlock.open } : {}),
    }

    return {
      id: raw.id,
      type: mappedType,
      text: mappedText,
      ...extra,
    }
  })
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
  const valueRef = useRef(value)
  valueRef.current = value
  const shownDoc = useRef(doc.id)
  shownDoc.current = doc.id
  const latestBodyText = useRef(body.text)
  latestBodyText.current = body.text

  useEffect(() => {
    // Re-parse only when switching documents or receiving a fresh Host epoch; local keystrokes never re-parse.
    setValue(toEditorBlocks(latestBodyText.current))
    setRawText(latestBodyText.current)
    setActiveHeadingId(null)
    setHeadingAnchor(null)
    setInlineTool(null)
  }, [doc.id, body.epoch])

  useEffect(() => {
    setSubpagesOpen(subpages.length > 0 || latestBodyText.current.trim() === '')
  }, [doc.id, subpages.length])

  const { commentsOpen } = useSyncExternalStore(listener => commands.ui.subscribe(listener), () => commands.ui.getSnapshot())
  const { marks, commentCounts } = useMemo(() => {
    const mine = comments.filter(comment => comment.on.kind === 'doc' && comment.on.id === doc.id)
    const counts = new Map<string, number>()
    const placed = mine.flatMap((comment) => {
      const thread = mine.find(item => item.id === comment.parent) ?? comment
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

  const edit = useCallback((blocks: MarkdownBlock[]): void => {
    // `valueRef` holds the shown page, so a callback kept from an earlier page must not save it there.
    if (readOnly || shownDoc.current !== doc.id) return
    const next = blocks.length > 0 ? blocks : [{ id: 'b0', type: 'p' as const, text: '' }]
    setValue(next)
    setRawText(serializeBlocks(next))
    commands.edit(doc.id, next)
  }, [commands, doc.id, readOnly])

  const editFromView = useCallback((nextView: kit.Block[]): void => {
    edit(fromEditorViewBlocks(nextView, valueRef.current))
  }, [edit])

  const editSource = (next: string): void => {
    setRawText(next)
    setValue(toEditorBlocks(next))
    commands.editRaw(doc.id, next)
  }

  const updateBlockText = useCallback((blockId: string, nextText: string): void => {
    edit(valueRef.current.map(item => item.id === blockId ? { ...item, text: nextText } : item))
  }, [edit])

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
    const rowEl = editorWrapRef.current?.querySelector<HTMLElement>(`[data-be-row][data-id="${blockId}"]`)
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
    const rowEl = editorWrapRef.current?.querySelector<HTMLElement>(`[data-be-row][data-id="${blockId}"] [data-be-text]`)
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

  const special = (block: { readonly id: string; readonly type: string; readonly text: string }): ReactNode => {
    if (block.type === 'table') {
      return (
        <TableBlock
          text={block.text}
          people={people}
          docs={docs}
          onOpen={onOpen}
          {...(onOpenFile === undefined ? {} : { onOpenFile })}
          {...(onOpenTask === undefined ? {} : { onOpenTask })}
          addRowLabel={t('table.addRow')}
          addColLabel={t('table.addCol')}
          headerRowLabel={t('table.headerRow')}
          deleteRowLabel={t('table.deleteRow')}
          deleteColLabel={t('table.deleteCol')}
          newColLabel={index => t('table.col', { n: index })}
          {...readOnly ? {} : { onChange: (nextMarkdown: string) => { updateBlockText(block.id, nextMarkdown) } }}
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

  const renderInlineChip = useCallback((token: kit.InlineRefToken): kit.InlineChipSpec => {
    switch (token.kind) {
      case 'mention': {
        const targetId = token.entityId ?? token.target
        const person = people.find(candidate => candidate.id === targetId)
        const emptyRawLabel = token.raw.startsWith('[](')
        const label = emptyRawLabel ? (person?.name ?? targetId) : (token.label || person?.name || targetId)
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
        return { kind: 'file', label: token.label, title: targetId }
      }
      case 'page': {
        const targetId = token.entityId ?? token.target
        const linked = docs.find(candidate => candidate.id === targetId)
        return docReferenceChip('page', token.label || linked?.title || targetId, linked)
      }
      case 'wiki': {
        const needle = token.target.trim().toLowerCase()
        const linked = docs.find(candidate => candidate.trashed !== true && (candidate.id === token.target || candidate.title.trim().toLowerCase() === needle))
        return docReferenceChip('wiki', token.label, linked)
      }
      case 'task':
        return { kind: 'task', label: token.label }
      case 'date':
        return { kind: 'date', label: token.label || token.target }
      case 'entity':
        return { kind: 'entity', label: token.label || `${token.entityKind ?? 'entity'}:${token.entityId ?? token.target}`, title: token.target }
      case 'link':
        return { kind: 'link', label: token.label, href: token.target }
    }
  }, [people, docs])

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
        return id
      }
      const nbId = newBlockId()
      edit([...curList.slice(0, index), { ...cur, text: stripped }, { id: nbId, type, text: initialText, ...extra }, tail, ...curList.slice(index + 1)])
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
              if (newId) updateBlockText(blockId, JSON.stringify({ pageId: newId, title }))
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
        onSelect: ({ id, stripped }) => {
          setDateDraft(isoDay(now))
          const caretOffset = measureCaretOffset(id)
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
        onSelect: ({ id, stripped }) => {
          setEmojiSearch('')
          const caretOffset = measureCaretOffset(id)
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
        onSelect: ({ id, stripped }) => {
          setMathDraft('E = mc^2')
          const caretOffset = measureCaretOffset(id)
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
  }, [commands, doc.id, doc.title, edit, measureBlockAnchor, measureCaretOffset, now, t, updateBlockText])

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
            document.querySelector(`[data-be-row][data-id="${h.id}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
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
    <SpaceDocHeader t={t} commands={commands} doc={doc} width="read" aside={outlineRail} readOnly={readOnly} {...report === undefined ? {} : { report }}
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
          className={css.sourceArea}
          readOnly={readOnly}
          aria-label={t('mode.source')}
          value={rawText}
          onChange={(e) => { editSource(e.target.value) }}
        />
      ) : (
        <div
          ref={editorWrapRef}
          className={css.blocks}
          data-comments-open={commentsOpen || undefined}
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
            key={`${doc.id}:${body.epoch}`}
            value={editorBlocks}
            readOnly={readOnly}
            onChange={editFromView}
            special={special}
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
              if (mode === 'url') {
                const target = valueRef.current.find(b => b.id === blockId)
                updateBlockText(blockId, target?.text ? `${target.text} ${url}` : url)
                return
              }
              if (mode === 'embed') {
                convertBlock(blockId, { id: blockId, type: 'embed', text: JSON.stringify({ url, caption: '' }) })
                return
              }
              const displayMode = mode === 'mention' ? 'mention' : mode === 'preview' ? 'preview' : 'bookmark'
              convertBlock(blockId, { id: blockId, type: 'bookmark', text: JSON.stringify({ url, title: '', description: '', displayMode }) })
            }}
            onCommentSelection={(range) => {
              commands.setAnchor(range)
              if (!commands.ui.getSnapshot().commentsOpen) commands.toggleComments()
            }}
            placeholder={t('editor.placeholder')}
            marks={marks}
            onMarkClick={() => { if (!commands.ui.getSnapshot().commentsOpen) commands.toggleComments() }}
            onRange={(range) => { commands.setAnchor(range) }}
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
            <Button variant="ghost" size="xs" icon={<Plus size={14} />} onClick={() => { void createSubpage() }}>
              {t('subpages.new')}
            </Button>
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
  )
}
