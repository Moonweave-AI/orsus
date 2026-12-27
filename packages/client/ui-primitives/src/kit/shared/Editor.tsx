/* oxlint-disable @stylistic/max-len, typescript/no-deprecated, typescript/no-non-null-assertion, typescript/no-redundant-type-constituents, typescript/no-unnecessary-condition, typescript/restrict-plus-operands -- ported from the design lab with its one-line handlers so the port stays diffable against the lab; execCommand and caretRangeFromPoint have no replacement for contentEditable editing */
import { I } from '../Icon.tsx'
import { cx } from '../cx.ts'
import { hueAngleOf as hueOf, initials } from '../../ds/Avatar.tsx'
import { ACTIVITY } from '../../avatar/Agent.tsx'
import { botLook, useLabTheme, type LabTheme } from '../../avatar/Bot.tsx'
import { useLabT, type LabCopyKey } from './copy.ts'
import { EntityChip, EntityRichText, useEntitySurface } from '../../EntitySurfaceContext.tsx'
import { MenuSurface } from '../../MenuSurface.tsx'
import { parseEntityUri, scanEntityRefs } from '@moonweaveai/orsus-entity-ref/types'
import { searchEmojiCatalog, type EmojiCatalogItem } from './emoji-catalog.ts'
import css from '../kit.module.css'
import { renderAvatarSvg } from 'open-bot-avatar'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ElementType, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  Bold, CalendarDays, Check, CheckSquare, ChevronRight, Code, Code2, Copy, File, FileText, GripVertical, Heading1,
  Heading2, Heading3, Info, Italic, Link2, List, ListChecks, ListCollapse, ListOrdered, MessageSquare, Minus,
  Plus, Quote, Strikethrough, Table2, Type, User, type LucideIcon,
} from 'lucide-react'
import { Menu, type MenuEntry } from './Menus.tsx'
import { isComposingKey } from '../../keyboard-composition.ts'
import { useUnmountSave } from '../../useUnmountSave.ts'

const plain = (): 'plaintext-only' | 'true' => { try { const d = document.createElement('div'); d.contentEditable = 'plaintext-only'; return d.contentEditable === 'plaintext-only' ? 'plaintext-only' : 'true' } catch (error) { void error; return 'true' } }

/** Entity chips rendered into the text positions that reference an entity. */
function entityChips(mounts: readonly EntityPortalMount[]) {
  return mounts.map(mount => createPortal(
    <EntityChip
      kind={mount.kind}
      id={mount.id}
      spaceId={mount.token.spaceId}
      anchor={mount.token.anchor}
      label={mount.token.label}
      size="sm"
    />,
    mount.container,
    mount.key,
  ))
}

/** The option list opened at the caret; a press on it keeps the text selection. */
function CaretList({ listRef, style, children }: { listRef: React.RefObject<HTMLDivElement>; style: React.CSSProperties; children: React.ReactNode }) {
  return (
    <div
      ref={listRef}
      className={cx(css.pop, css.beSlash)}
      data-popover-portal=""
      role="listbox"
      contentEditable={false}
      onMouseDown={(e) => { e.preventDefault() }}
      style={style}
    >
      {children}
    </div>
  )
}

/**
 * Seamless inline text: typeset content with no border or background at rest, a caret where clicked, a placeholder only while focused and empty, and no focus ring, outline or fill on the text (the caret is the focus indicator).
 * Single-line by default: Enter calls `onCommit`, Esc restores the value from focus time and calls `onCancel`. `multiline` lets Enter insert a line break. Controlled via `value`/`onChange`.
 * When `richEntities !== false`, values containing `orsus://` / `cantilune://` / `dsh://` entity references or shorthands render as atomic {@link EntityChip} badges both at rest and while editing, and `@` / `[[` opens an inline entity picker when candidates are provided.
 * @param props - controlled value, commit/change callbacks, display tag, entity rendering options, and optional picker candidates.
 * @returns inline editable text element.
 */
export function InlineText({
  value,
  onChange,
  onCommit,
  onCancel,
  placeholder,
  multiline,
  as: Tag = 'span',
  className,
  readOnly,
  autoFocus,
  selectAll,
  ariaLabel,
  richEntities = true,
  includeShorthand = true,
  objects,
  mentionItems,
  wikilinkItems,
}: {
  value: string
  onChange?: ((v: string) => void) | undefined
  onCommit?: ((v: string) => void) | undefined
  onCancel?: (() => void) | undefined
  placeholder?: string | undefined
  multiline?: boolean | undefined
  as?: ElementType | undefined
  className?: string | undefined
  readOnly?: boolean | undefined
  autoFocus?: boolean | undefined
  selectAll?: boolean | undefined
  ariaLabel?: string | undefined
  /** Render entity refs as inline chips (default `true`). */
  richEntities?: boolean | undefined
  /** Match built-in shorthand prefixes like `CAN-42` (default `true`). */
  includeShorthand?: boolean | undefined
  /** Optional categorized workspace objects for `@` picker while editing. */
  objects?: readonly EditorObjectItem[] | undefined
  /** Optional people/agents for `@` picker while editing. */
  mentionItems?: readonly MentionCandidate[] | undefined
  /** Optional docs/databases for `[[` picker while editing. */
  wikilinkItems?: readonly WikilinkCandidate[] | undefined
}) {
  const ref = useRef<HTMLElement>(null)
  const initial = useRef(value)
  // Without `onChange` the owner learns the text only at commit, so typed text is held here until then.
  const holdsDraft = onChange === undefined
  const typed = useRef(false)
  const owed = useUnmountSave()
  const commitRef = useRef(onCommit)
  commitRef.current = onCommit
  const holdText = (next: string) => {
    if (next === initial.current) owed.drop()
    else owed.hold(() => { commitRef.current?.(next) })
  }
  const theme = useLabTheme()
  const [editing, setEditing] = useState(Boolean(autoFocus))
  const [entityMounts, setEntityMounts] = useState<EntityPortalMount[]>([])
  const [picker, setPicker] = useState<{ mode: 'at' | 'wiki'; el: HTMLElement; start: number; end: number; q: string; i: number; x: number; y: number } | null>(null)
  const pendingFocus = useRef(false)
  const hasEntityRefs =  richEntities && value !== '' && scanEntityRefs(value, { includeShorthand }).length > 0
  const showRich = !editing && hasEntityRefs

  useLayoutEffect(() => {
    const el = ref.current
    if (!el || showRich) return
    // A value that arrives while a person types must not replace the uncommitted text.
    if (holdsDraft && typed.current && document.activeElement === el) return
    if (richEntities && value !== '') {
      const segments = parseInlineSegments(value)
      const hasRich = segments.some(seg => seg.token !== null)
      if (hasRich) {
        if (el.dataset.synced !== '1' || readBlockMarkdown(el) !== value) {
          const mounts = syncRichDom(el, segments, theme)
          setEntityMounts(mounts)
        }
        return
      }
    }
    if (hasRichDom(el) || el.textContent !== value) {
      el.textContent = value
      delete el.dataset.chipSig
      setEntityMounts(prev => (prev.length === 0 ? prev : []))
    }
    el.dataset.synced = '1'
  }, [value, showRich, richEntities, theme, holdsDraft])

  useEffect(() => {
    if ((autoFocus || pendingFocus.current) && !showRich && ref.current) {
      pendingFocus.current = false
      ref.current.focus()
      const r = document.createRange()
      r.selectNodeContents(ref.current)
      if (!selectAll) r.collapse(false)
      const s = getSelection()
      s?.removeAllRanges()
      s?.addRange(r)
    }
  }, [autoFocus, selectAll, showRich])

  const pickerItems: readonly { readonly id: string; readonly label: string; readonly subtitle?: string | undefined; readonly markdown: string }[] = (() => {
    if (!picker) return []
    const q = picker.q.trim().toLowerCase()
    if (picker.mode === 'wiki') {
      return (wikilinkItems ?? [])
        .filter(w => q === '' || w.title.toLowerCase().includes(q))
        .slice(0, 8)
        .map(w => ({
          id: w.id,
          label: w.title,
          markdown: `[${w.title}](orsus://${w.kind === 'db' ? 'db' : 'doc'}/${encodeURIComponent(w.id)})`,
        }))
    }
    if (objects && objects.length > 0) {
      return objects
        .filter(o => q === '' || o.label.toLowerCase().includes(q) || (o.subtitle?.toLowerCase().includes(q) ?? false))
        .slice(0, 8)
        .map(o => ({ id: `${o.kind}:${o.id}`, label: o.label, subtitle: o.subtitle, markdown: o.markdown }))
    }
    return (mentionItems ?? [])
      .filter(m => q === '' || m.name.toLowerCase().includes(q))
      .slice(0, 8)
      .map(m => ({
        id: m.id,
        label: m.name,
        markdown: `[${m.name}](orsus://${m.kind === 'agent' ? 'agent' : 'person'}/${encodeURIComponent(m.id)})`,
      }))
  })()

  const syncInlinePicker = (el: HTMLElement, text: string) => {
    const hasAt = (objects !== undefined && objects.length > 0) || (mentionItems !== undefined && mentionItems.length > 0)
    const hasWiki = wikilinkItems !== undefined && wikilinkItems.length > 0
    if (!hasAt && !hasWiki) { setPicker(null); return }
    const rect = el.getBoundingClientRect?.()
    const x = rect?.left ?? 0
    const y = (rect?.bottom ?? 0) + 4
    if (hasWiki) {
      const wm = /\[\[([^[\]\n]{0,40})$/.exec(text)
      if (wm) { setPicker({ mode: 'wiki', el, start: wm.index, end: text.length, q: wm[1] ?? '', i: 0, x, y }); return }
    }
    if (hasAt) {
      const mm = MENTION_TRIGGER_RE.exec(text)
      if (mm) {
        const atIdx = text.lastIndexOf('@')
        setPicker({ mode: 'at', el, start: atIdx, end: text.length, q: mm[1] ?? '', i: 0, x, y })
        return
      }
    }
    setPicker(null)
  }

  const pickInlineEntry = (item: { readonly markdown: string }) => {
    if (!picker) return
    const cur = readBlockMarkdown(picker.el)
    const next = `${cur.slice(0, picker.start)}${item.markdown} ${cur.slice(picker.end)}`
    setPicker(null)
    holdText(next)
    // Without `onChange` no new value comes back, so the field shows the choice itself until the commit.
    if (onChange === undefined) setEntityMounts(syncRichDom(picker.el, parseInlineSegments(next), theme))
    else onChange(next)
  }

  if (showRich) {
    return (
      <Tag
        className={cx(css.inl, className)}
        role="textbox"
        tabIndex={readOnly ? undefined : 0}
        aria-label={ariaLabel ?? placeholder}
        aria-multiline={multiline || undefined}
        aria-readonly={readOnly || undefined}
        data-ph={placeholder}
        data-rich-display=""
        onFocus={readOnly ? undefined : () => { pendingFocus.current = true; setEditing(true) }}
        onClick={readOnly ? undefined : (e: React.MouseEvent<HTMLElement>) => {
          if ((e.target as HTMLElement | null)?.closest('[data-entity-chip]') !== null) return
          pendingFocus.current = true
          setEditing(true)
        }}
      >
        <EntityRichText text={value} includeShorthand={includeShorthand} />
      </Tag>
    )
  }
  const portalRoot = typeof document === 'undefined' ? null : document.body
  return (
    <>
      <Tag ref={ref} className={cx(css.inl, className)} contentEditable={readOnly ? false : (hasEntityRefs ? 'true' : plain())} suppressContentEditableWarning spellCheck={false} role="textbox" aria-label={ariaLabel ?? placeholder} aria-multiline={multiline || undefined} data-ph={placeholder} data-empty={value === '' || undefined}
        onFocus={() => { initial.current = value; typed.current = false; setEditing(true) }}
        onBlur={(e: React.FocusEvent<HTMLElement>) => {
          setPicker(null)
          typed.current = false
          owed.drop()
          const next = readBlockMarkdown(e.currentTarget)
          onCommit?.(next)
          if (richEntities && scanEntityRefs(next, { includeShorthand }).length > 0) setEditing(false)
        }}
        onInput={(e: React.FormEvent<HTMLElement>) => {
          const next = readBlockMarkdown(e.currentTarget)
          typed.current = true
          // The owner may only learn the text at commit, so the placeholder follows the typed text here.
          e.currentTarget.toggleAttribute('data-empty', next === '')
          holdText(next)
          onChange?.(next)
          syncInlinePicker(e.currentTarget, next)
        }}
        onKeyDown={(e: React.KeyboardEvent<HTMLElement>) => {
          if (isComposingKey(e)) return
          if (picker && pickerItems.length > 0) {
            if (e.key === 'ArrowDown') { e.preventDefault(); setPicker({ ...picker, i: (picker.i + 1) % pickerItems.length }); return }
            if (e.key === 'ArrowUp') { e.preventDefault(); setPicker({ ...picker, i: (picker.i - 1 + pickerItems.length) % pickerItems.length }); return }
            if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); const chosen = pickerItems[Math.min(picker.i, pickerItems.length - 1)]; if (chosen) pickInlineEntry(chosen); return }
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setPicker(null); return }
          }
          if (e.key === 'Enter' && !multiline) { e.preventDefault(); e.currentTarget.blur() }
          else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); owed.drop(); const restored = holdsDraft ? value : initial.current; e.currentTarget.textContent = restored; onChange?.(restored); onCancel?.(); e.currentTarget.blur() }
        }}
        onPaste={(e: React.ClipboardEvent<HTMLElement>) => { e.preventDefault(); const txt = e.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n'); document.execCommand('insertText', false, multiline ? txt : txt.replace(/\n+/g, ' ')) }} />
      {entityChips(entityMounts)}
      {portalRoot && picker && pickerItems.length > 0 && createPortal(
        <div
          className={cx(css.pop, css.beSlash)}
          data-popover-portal=""
          role="listbox"
          contentEditable={false}
          onMouseDown={(e) => { e.preventDefault() }}
          style={{ position: 'fixed', left: Math.max(8, Math.min(picker.x, innerWidth - 280)), top: picker.y, maxHeight: 240, overflowY: 'auto', zIndex: 1100, width: 268 }}
        >
          {pickerItems.map((item, idx) => (
            <button
              key={item.id}
              type="button"
              role="option"
              aria-selected={idx === Math.min(picker.i, pickerItems.length - 1)}
              className={css.menuItem}
              data-active={idx === Math.min(picker.i, pickerItems.length - 1)}
              onMouseDown={(e) => { e.preventDefault(); pickInlineEntry(item) }}
            >
              <span className={css.grow}>{item.label}</span>
              {item.subtitle && <span className={cx(css.sc, css.c3)}>{item.subtitle}</span>}
            </button>
          ))}
        </div>,
        portalRoot,
      )}
    </>
  )
}

/* ---------- Block editor ---------- */
/** Editable prose block types handled natively inside {@link BlockEditor}. */
export type TextType = 'p' | 'h1' | 'h2' | 'h3' | 'h4' | 'bullet' | 'num' | 'todo' | 'quote' | 'callout' | 'toggle' | 'code'
/** Text types are editable in the shared surface; `divider` and any other string (table, database view, intro) are rendered by the `special` prop. */
export type BlockType = TextType | 'divider' | (string & {})
const PROSE_KINDS: string[] = ['p', 'h1', 'h2', 'h3', 'h4', 'bullet', 'num', 'todo', 'quote', 'callout', 'toggle', 'code']
/** One document block in {@link BlockEditor}. */
export interface Block { id: string; type: BlockType; /** Text content; '' for special blocks. */ text: string; checked?: boolean | undefined; /** List nesting depth (0..6) controlled by Tab / Shift+Tab. */ indent?: number | undefined; /** Optional code fence language. */ lang?: string | undefined; /** Optional callout tone (e.g. note, tip, warning). */ tone?: string | undefined; /** Agent id when an agent wrote the block (row gets data-agent). */ agent?: string | undefined; /** Payload for special blocks. */ data?: unknown | undefined }
/** Display mode selected from the URL-paste floating popover in {@link BlockEditor}. */
export type PasteUrlMode = 'url' | 'mention' | 'preview' | 'bookmark' | 'embed'
/** Payload delivered to {@link BlockEditor} `onPasteUrl` when the user chooses a URL display mode. */
export interface PasteUrlAction {
  /** Pasted HTTP(S) URL. */
  readonly url: string
  /** Block id into which the URL was pasted. */
  readonly blockId: string
  /** Chosen display mode. */
  readonly mode: PasteUrlMode
}
/** Candidate offered by `[[` wikilink autocomplete. */
export interface WikilinkCandidate { readonly id: string; readonly title: string; readonly kind: string }
/** Candidate offered by `@` mention autocomplete when no categorized `objects` list is provided. */
export interface MentionCandidate { readonly id: string; readonly name: string; readonly kind: 'human' | 'agent' }
/** Kind of atomic inline reference chip rendered inside an editable prose block. */
export type InlineRefKind = 'mention' | 'page' | 'file' | 'task' | 'date' | 'wiki' | 'link' | 'entity'
/** Parsed inline reference token inside a prose block. */
export interface InlineRefToken {
  readonly kind: InlineRefKind
  readonly raw: string
  readonly label: string
  readonly target: string
  /** Canonical Orsus entity kind when parsed from an `orsus://` URI. */
  readonly entityKind?: string | undefined
  /** Canonical Orsus entity id when parsed from an `orsus://` URI. */
  readonly entityId?: string | undefined
  /** Optional explicit Space identifier from an `orsus://` URI. */
  readonly spaceId?: string | undefined
  /** Optional intra-entity anchor from an `orsus://` URI. */
  readonly anchor?: string | undefined
}
/** Visual descriptor for one atomic inline chip inside an editable block. */
export interface InlineChipSpec {
  readonly label: string
  readonly kind: InlineRefKind
  readonly title?: string | undefined
  /** Without `avatarKind`, marks a mention as an agent. */
  readonly accent?: boolean | undefined
  readonly href?: string | undefined
  /** Render a live avatar (`'agent'` open-bot-avatar SVG or `'human'` circular monogram) for mention chips. */
  readonly avatarKind?: 'agent' | 'human' | undefined
  /** Deterministic seed for agent/human avatar look and color. */
  readonly avatarSeed?: string | undefined
  /** Optional emoji glyph shown on page/database chips. */
  readonly iconEmoji?: string | undefined
  /** Optional image URL or data URL shown on page/database chips. */
  readonly iconImage?: string | undefined
  /** Optional CSS tint color for vector icons on chips. */
  readonly iconColor?: string | undefined
}
/** Category of an insertable object in the `@` / slash object picker. */
export type EditorObjectKind = 'person' | 'page' | 'task' | 'file' | 'date'
/** One workspace object offered in the categorized `@` / slash object picker. */
export interface EditorObjectItem {
  readonly id: string
  readonly kind: EditorObjectKind
  readonly label: string
  readonly subtitle?: string | undefined
  /** Exact Markdown token inserted when selected (for example `[Atlas](mention:atlas)`). */
  readonly markdown: string
  /** Optional avatar or icon rendered beside the label. */
  readonly icon?: ReactNode | undefined
}
/** Localized category headings for the categorized object picker. */
export interface ObjectPickerLabels {
  readonly people: string
  readonly pages: string
  readonly tasks: string
  readonly files: string
  readonly dates: string
  readonly empty: string
}
/** Localized aria labels for the floating selection formatting toolbar. */
export interface FormatToolbarLabels {
  readonly bold: string
  readonly italic: string
  readonly strike: string
  readonly code: string
  readonly link: string
  readonly comment: string
}
/** Logical section in the Notion-style `/` slash menu. */
export type SlashSection = 'basic' | 'media' | 'database' | 'advanced'
/** Localized headings for the 4 slash-menu sections. */
export interface SlashSectionLabels {
  readonly basic: string
  readonly media: string
  readonly database: string
  readonly advanced: string
}
/** Entry in the `/` slash block menu. */
export interface SlashItem {
  type: string
  icon: LucideIcon
  labelKey?: LabCopyKey | undefined
  /** Optional pre-localized display label when no `labelKey` exists in lab copy. */
  label?: string | undefined
  /** Optional short description shown beneath the label in the slash menu. */
  description?: string | undefined
  /** Optional section grouping (`basic`, `media`, `database`, `advanced`). */
  section?: SlashSection | undefined
  /** Optional extra English/Chinese search aliases for multi-word slash filtering. */
  keywords?: readonly string[] | undefined
  md?: string | undefined
  /** Optional initial text inserted when creating a non-prose block. */
  initial?: string | undefined
  /** When set, choosing this slash entry opens the interactive object picker filtered to the given category (or all). */
  pickerKind?: EditorObjectKind | 'all' | undefined
  /** Optional custom handler invoked instead of default block insertion when selected. */
  onSelect?: ((ctx: { readonly id: string; readonly index: number; readonly stripped: string; readonly block: Block }) => boolean | void) | undefined
}

const SLASH_SECTION_ORDER: readonly SlashSection[] = ['basic', 'media', 'database', 'advanced']

const SLASH: SlashItem[] = [
  { type: 'p', icon: Type, labelKey: 'kText', md: '' }, { type: 'h1', icon: Heading1, labelKey: 'kHeading1', md: '#' }, { type: 'h2', icon: Heading2, labelKey: 'kHeading2', md: '##' }, { type: 'h3', icon: Heading3, labelKey: 'kHeading3', md: '###' },
  { type: 'bullet', icon: List, labelKey: 'kBulletedList', md: '-' }, { type: 'num', icon: ListOrdered, labelKey: 'kNumberedList', md: '1.' }, { type: 'todo', icon: ListChecks, labelKey: 'kToDo', md: '[]' }, { type: 'callout', icon: Info, labelKey: 'kCallout' }, { type: 'quote', icon: Quote, labelKey: 'kQuote', md: '>' }, { type: 'toggle', icon: ListCollapse, labelKey: 'kToggle' }, { type: 'code', icon: Code2, labelKey: 'kCodeBlock', md: '```' }, { type: 'divider', icon: Minus, labelKey: 'kDivider', md: '---' },
  { type: 'table', icon: Table2, md: '| |' },
]
const MD: Record<string, { type: BlockType; checked?: boolean }> = {
  '#': { type: 'h1' },
  '##': { type: 'h2' },
  '###': { type: 'h3' },
  '####': { type: 'h4' },
  '-': { type: 'bullet' },
  '*': { type: 'bullet' },
  '+': { type: 'bullet' },
  '1.': { type: 'num' },
  '[]': { type: 'todo', checked: false },
  '[ ]': { type: 'todo', checked: false },
  '[x]': { type: 'todo', checked: true },
  '[X]': { type: 'todo', checked: true },
  '>': { type: 'quote' },
}
const CODE_FENCE_RE = /^```([a-zA-Z0-9_+-]*)$/
const DEFAULT_TABLE_MD = '|  |  |\n| --- | --- |\n|  |  |'
const SLASH_TRIGGER_RE = /(?:^|[\s\u3000-\u9FFF\uF900-\uFAFF\uAC00-\uD7AF\uFF00-\uFFEF])\/([a-zA-Z0-9\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af _-]{0,32})$/
const MENTION_TRIGGER_RE = /(?:^|[\s\u3000-\u9FFF\uF900-\uFAFF\uAC00-\uD7AF\uFF00-\uFFEF])@([^\s@]{0,30})$/
const EMOJI_TRIGGER_RE = /(?:^|[\s\u3000-\u9FFF\uF900-\uFAFF\uAC00-\uD7AF\uFF00-\uFFEF]):([a-zA-Z0-9_+\-\u4e00-\u9fff]{1,24})$/
const STANDALONE_HTTP_URL_RE = /^https?:\/\/[^\s<>"]+$/i
const INLINE_REF_RE = /\[([^\]]*)\]\(([^)\s]+)\)|\[\[([^\]|]+)(?:\|([^\]]*))?\]\]/g
const INLINE_FMT_RE = /(\*\*[^*\n]+\*\*|\*[^*\n]+\*|~~[^~\n]+~~|`[^`\n]+`)/g
const BARE_ENTITY_URI_RE = /(?:orsus|cantilune|dsh):\/\/[^\s)\]}"'`,;]+/gu
const BARE_TASK_RE = /\b[A-Z]{2,8}-\d+\b/g

function inlineKindForEntity(entityKind: string): InlineRefKind {
  switch (entityKind) {
    case 'person':
    case 'agent':
      return 'mention'
    case 'doc':
    case 'db':
      return 'page'
    case 'task':
      return 'task'
    case 'file':
      return 'file'
    default:
      return 'entity'
  }
}

function trimEntityUriPunctuation(raw: string): string {
  const schemeEnd = raw.indexOf('://')
  const minLen = schemeEnd >= 0 ? schemeEnd + 3 : 0
  let end = raw.length
  while (end > minLen) {
    const ch = raw[end - 1]
    if (ch === '.' || ch === '!' || ch === '?' || ch === ':') { end -= 1; continue }
    break
  }
  return raw.slice(0, end)
}
const OBJECT_KIND_ORDER: readonly EditorObjectKind[] = ['person', 'page', 'task', 'file', 'date']
const SVG_NS = 'http://www.w3.org/2000/svg'

function isSubsequence(needle: string, haystack: string): boolean {
  let ni = 0
  for (let hi = 0; hi < haystack.length && ni < needle.length; hi += 1) {
    if (haystack[hi] === needle[ni]) ni += 1
  }
  return ni === needle.length
}

/**
 * Multi-word fuzzy matcher for `/` slash menu queries across localized labels, block type ids, descriptions, and aliases.
 * @param item - candidate slash menu entry.
 * @param label - localized display label of the item.
 * @param rawQuery - text typed after `/`.
 * @returns true when every query token matches as a substring or ordered subsequence.
 */
export function matchesSlashQuery(item: SlashItem, label: string, rawQuery: string): boolean {
  const trimmed = rawQuery.trim().toLowerCase()
  if (trimmed === '') return true
  const haystack = [label, item.type, item.description ?? '', item.md ?? '', ...(item.keywords ?? [])].join(' ').toLowerCase()
  const compact = haystack.replace(/\s+/g, '')
  const tokens = trimmed.split(/\s+/).filter(Boolean)
  return tokens.every(tok => haystack.includes(tok) || (tok.length >= 2 && isSubsequence(tok, compact)))
}

let seq = 0
/**
 * Generate a unique block id for the current page session.
 * @returns unique block identifier.
 */
export const newBlockId = () => `b${Date.now().toString(36)}${(seq++).toString(36)}`

interface InlineFormatSpec {
  readonly kind: 'bold' | 'italic' | 'strike' | 'code'
  readonly open: string
  readonly close: string
  readonly inner: string
}

interface InlineSegment {
  readonly start: number
  readonly end: number
  readonly text: string
  readonly token: InlineRefToken | null
  readonly format?: InlineFormatSpec | undefined
}

function pushPlainWithFormat(segments: InlineSegment[], chunk: string, baseOffset: number): void {
  let last = 0
  for (const match of chunk.matchAll(INLINE_FMT_RE)) {
    const idx = match.index
    if (idx > last) {
      const text = chunk.slice(last, idx)
      segments.push({ start: baseOffset + last, end: baseOffset + idx, text, token: null })
    }
    const raw = match[0]
    let fmt: InlineFormatSpec
    if (raw.startsWith('**') && raw.endsWith('**')) fmt = { kind: 'bold', open: '**', close: '**', inner: raw.slice(2, -2) }
    else if (raw.startsWith('~~') && raw.endsWith('~~')) fmt = { kind: 'strike', open: '~~', close: '~~', inner: raw.slice(2, -2) }
    else if (raw.startsWith('`') && raw.endsWith('`')) fmt = { kind: 'code', open: '`', close: '`', inner: raw.slice(1, -1) }
    else fmt = { kind: 'italic', open: '*', close: '*', inner: raw.slice(1, -1) }
    segments.push({ start: baseOffset + idx, end: baseOffset + idx + raw.length, text: raw, token: null, format: fmt })
    last = idx + raw.length
  }
  if (last < chunk.length) {
    const text = chunk.slice(last)
    segments.push({ start: baseOffset + last, end: baseOffset + chunk.length, text, token: null })
  }
}

function pushPlainWithTasks(segments: InlineSegment[], chunk: string, baseOffset: number): void {
  let last = 0
  for (const match of chunk.matchAll(BARE_TASK_RE)) {
    const idx = match.index
    if (idx > last) pushPlainWithFormat(segments, chunk.slice(last, idx), baseOffset + last)
    const raw = match[0]
    segments.push({
      start: baseOffset + idx,
      end: baseOffset + idx + raw.length,
      text: raw,
      token: { kind: 'task', raw, label: raw, target: raw },
    })
    last = idx + raw.length
  }
  if (last < chunk.length) pushPlainWithFormat(segments, chunk.slice(last), baseOffset + last)
}

function pushPlainWithEntitiesAndTasks(segments: InlineSegment[], chunk: string, baseOffset: number): void {
  let last = 0
  for (const match of chunk.matchAll(BARE_ENTITY_URI_RE)) {
    const idx = match.index
    const candidate = trimEntityUriPunctuation(match[0])
    const parsed = parseEntityUri(candidate)
    if (parsed === undefined) continue
    if (idx > last) pushPlainWithTasks(segments, chunk.slice(last, idx), baseOffset + last)
    const label = `${parsed.kind}:${parsed.id.slice(0, 8)}`
    segments.push({
      start: baseOffset + idx,
      end: baseOffset + idx + candidate.length,
      text: candidate,
      token: {
        kind: inlineKindForEntity(parsed.kind),
        raw: candidate,
        label,
        target: parsed.id,
        entityKind: parsed.kind,
        entityId: parsed.id,
        spaceId: parsed.spaceId,
        anchor: parsed.anchor,
      },
    })
    last = idx + candidate.length
  }
  if (last < chunk.length) pushPlainWithTasks(segments, chunk.slice(last), baseOffset + last)
}

function parseInlineSegments(text: string): InlineSegment[] {
  const segments: InlineSegment[] = []
  let last = 0
  for (const match of text.matchAll(INLINE_REF_RE)) {
    const idx = match.index
    if (idx > last) pushPlainWithEntitiesAndTasks(segments, text.slice(last, idx), last)
    const raw = match[0]
    if (match[3] !== undefined) {
      const target = match[3].trim()
      const label = (match[4] ?? target).trim() || target
      segments.push({ start: idx, end: idx + raw.length, text: raw, token: { kind: 'wiki', raw, label, target } })
    } else {
      const rawLabel = match[1] ?? ''
      const rawTarget = match[2] ?? ''
      const parsedEntity = parseEntityUri(rawTarget)
      if (parsedEntity !== undefined) {
        const cleanedLabel = rawLabel.trim() || `${parsedEntity.kind}:${parsedEntity.id.slice(0, 8)}`
        segments.push({
          start: idx,
          end: idx + raw.length,
          text: raw,
          token: {
            kind: inlineKindForEntity(parsedEntity.kind),
            raw,
            label: cleanedLabel,
            target: parsedEntity.id,
            entityKind: parsedEntity.kind,
            entityId: parsedEntity.id,
            spaceId: parsedEntity.spaceId,
            anchor: parsedEntity.anchor,
          },
        })
      } else {
        let kind: InlineRefKind = 'link'
        let target = rawTarget
        if (rawTarget.startsWith('mention:')) { kind = 'mention'; target = rawTarget.slice('mention:'.length) }
        else if (rawTarget.startsWith('page:')) { kind = 'page'; target = rawTarget.slice('page:'.length) }
        else if (rawTarget.startsWith('dsh-file:')) { kind = 'file'; target = rawTarget.slice('dsh-file:'.length) }
        else if (rawTarget.startsWith('task:')) { kind = 'task'; target = rawTarget.slice('task:'.length) }
        else if (rawTarget.startsWith('date:')) { kind = 'date'; target = rawTarget.slice('date:'.length) }
        const cleanedLabel = kind === 'mention' ? (rawLabel.replace(/^@/, '') || target) : (rawLabel || target)
        segments.push({ start: idx, end: idx + raw.length, text: raw, token: { kind, raw, label: cleanedLabel, target } })
      }
    }
    last = idx + raw.length
  }
  if (last < text.length) pushPlainWithEntitiesAndTasks(segments, text.slice(last), last)
  return segments
}

const hasRichDom = (te: HTMLElement): boolean => te.querySelector('[data-inline-raw], [data-fmt-open]') !== null

/**
 * Serialize a `[data-be-text]` element's DOM back into its Markdown string, reading atomic `data-inline-raw` chips and formatted runs verbatim.
 * @param te - editable block text container.
 * @returns block Markdown text.
 */
function readBlockMarkdown(te: HTMLElement): string {
  if (!hasRichDom(te)) return (te.textContent ?? '').replace(/\u200B/g, '')
  const readChildren = (parent: Node): string => {
    let out = ''
    for (const child of parent.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        out += (child.textContent ?? '').replace(/\u200B/g, '')
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        const el = child as HTMLElement
        if (el.dataset.inlineRaw !== undefined) {
          out += el.dataset.inlineRaw
        } else if (el.dataset.fmtOpen !== undefined && el.dataset.fmtClose !== undefined) {
          const inner = readChildren(el)
          if (inner !== '') out += `${el.dataset.fmtOpen}${inner}${el.dataset.fmtClose}`
        } else if (el.tagName === 'BR') {
          // Skip browser-inserted empty-block <br>.
        } else {
          out += readChildren(el)
        }
      }
    }
    return out
  }
  return readChildren(te)
}

function makeChipSvg(kind: InlineRefKind, color?: string  ): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('width', '12')
  svg.setAttribute('height', '12')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '2')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')
  svg.style.flex = 'none'
  svg.style.opacity = color ? '1' : '0.78'
  if (color) svg.style.color = color
  const add = (tag: string, attrs: Record<string, string>) => {
    const el = document.createElementNS(SVG_NS, tag)
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v)
    svg.appendChild(el)
  }
  switch (kind) {
    case 'mention':
      add('circle', { cx: '12', cy: '8', r: '4' })
      add('path', { d: 'M5 20a7 7 0 0 1 14 0' })
      break
    case 'page':
    case 'wiki':
      add('path', { d: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z' })
      add('polyline', { points: '14 2 14 8 20 8' })
      break
    case 'file':
      add('path', { d: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z' })
      add('path', { d: 'M14 2v6h6' })
      add('line', { x1: '8', y1: '13', x2: '16', y2: '13' })
      add('line', { x1: '8', y1: '17', x2: '13', y2: '17' })
      break
    case 'task':
      add('rect', { x: '3', y: '3', width: '18', height: '18', rx: '3' })
      add('path', { d: 'm9 12 2 2 4-4' })
      break
    case 'date':
      add('rect', { x: '3', y: '4', width: '18', height: '18', rx: '2' })
      add('line', { x1: '16', y1: '2', x2: '16', y2: '6' })
      add('line', { x1: '8', y1: '2', x2: '8', y2: '6' })
      add('line', { x1: '3', y1: '10', x2: '21', y2: '10' })
      break
    case 'link':
    case 'entity':
      add('path', { d: 'M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71' })
      add('path', { d: 'M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71' })
      break
  }
  return svg
}

function makeChipLeading(spec: InlineChipSpec, theme: LabTheme): HTMLElement | SVGSVGElement {
  if (spec.kind === 'mention' && (spec.avatarKind === 'agent' || (spec.avatarKind === undefined && spec.accent))) {
    const seed = spec.avatarSeed ?? spec.label
    const look = botLook(seed, theme)
    const wrap = document.createElement('span')
    wrap.dataset.chipAvatar = 'agent'
    wrap.setAttribute('aria-hidden', 'true')
    wrap.style.width = '14px'
    wrap.style.height = '14px'
    wrap.style.position = 'relative'
    wrap.style.borderRadius = '30%'
    wrap.style.background = 'var(--dsw-state-hover)'
    wrap.style.flex = 'none'
    wrap.innerHTML = renderAvatarSvg(look.def, { color: look.color, state: 'idle', mood: 'neutral', size: 12, time: 1.2, stateAge: 1.2, reducedMotion: true })
    // Out of the flow, the portrait leaves the chip's baseline at the bottom of its tile.
    const portrait = wrap.querySelector('svg')
    if (portrait !== null) { portrait.style.position = 'absolute'; portrait.style.inset = '1px' }
    const dot = document.createElement('i')
    dot.className = cx(css.prsDot, css.agavDot)
    dot.style.setProperty('--ps', '8px')
    dot.style.setProperty('--pc', ACTIVITY.idle.tone)
    wrap.append(dot)
    return wrap
  }
  if (spec.kind === 'mention' && spec.avatarKind === 'human') {
    const hue = hueOf(spec.avatarSeed ?? spec.label)
    const badge = document.createElement('span')
    badge.dataset.chipAvatar = 'human'
    badge.setAttribute('aria-hidden', 'true')
    badge.style.display = 'inline-flex'
    badge.style.alignItems = 'center'
    badge.style.justifyContent = 'center'
    badge.style.width = '14px'
    badge.style.height = '14px'
    badge.style.borderRadius = 'var(--dsw-radius-full)'
    badge.style.background = `hsl(${hue} 52% 44%)`
    badge.style.color = 'var(--dsw-accent-fg)'
    badge.style.fontSize = 'var(--dsw-font-size-11)'
    badge.style.fontWeight = '600'
    badge.style.lineHeight = '1'
    badge.style.flex = 'none'
    badge.textContent = initials(spec.label)
    return badge
  }
  if (spec.iconImage) {
    const img = document.createElement('img')
    img.src = spec.iconImage
    img.alt = ''
    img.setAttribute('aria-hidden', 'true')
    img.style.width = '14px'
    img.style.height = '14px'
    img.style.borderRadius = 'var(--dsw-radius-4)'
    img.style.objectFit = 'cover'
    img.style.flex = 'none'
    // Many sites offer only a black icon, which a dark page would hide.
    if (spec.kind === 'link') { img.style.background = 'var(--dsw-gray-0)'; img.style.padding = '1px' }
    img.addEventListener('error', () => { img.replaceWith(makeChipSvg(spec.kind, spec.iconColor)) })
    return img
  }
  if (spec.iconEmoji) {
    const emo = document.createElement('span')
    emo.setAttribute('aria-hidden', 'true')
    emo.style.fontSize = 'var(--dsw-font-size-12)'
    emo.style.lineHeight = '1'
    emo.style.flex = 'none'
    emo.textContent = spec.iconEmoji
    return emo
  }
  return makeChipSvg(spec.kind, spec.iconColor)
}

function createChipElement(token: InlineRefToken, theme: LabTheme, renderInlineChip?: ((token: InlineRefToken) => InlineChipSpec)  ): HTMLElement {
  const spec: InlineChipSpec = renderInlineChip?.(token) ?? {
    label: token.label,
    kind: token.kind,
    title: token.kind === 'file' ? token.target : undefined,
    href: token.kind === 'link' ? token.target : undefined,
  }
  const isLink = spec.kind === 'link'
  const el = document.createElement(isLink ? 'a' : 'span')
  el.contentEditable = 'false'
  el.dataset.inlineChip = ''
  el.dataset.inlineRaw = token.raw
  el.dataset.inlineKind = spec.kind
  el.dataset.inlineTarget = token.target
  el.dataset.inlineLabel = spec.label
  if (spec.title) el.title = spec.title
  if (isLink) {
    const a = el as HTMLAnchorElement
    const href = spec.href ?? token.target
    // A link written by someone else must not carry a script; browsers ignore blanks inside a scheme.
    if (!/^(?:javascript|vbscript|data):/iu.test(href.replace(/[\u0000-\u0020]/gu, ''))) a.href = href
    a.target = '_blank'
    a.rel = 'noreferrer noopener'
    a.style.display = 'inline-flex'
    a.style.alignItems = 'center'
    a.style.gap = '4px'
    a.style.color = 'var(--dsw-text-1)'
    a.style.textDecoration = 'underline'
    a.style.textDecorationColor = 'var(--dsw-border-strong)'
    a.style.textUnderlineOffset = '3px'
    a.style.cursor = 'pointer'
    a.style.userSelect = 'none'
  } else {
    if (spec.kind !== 'mention') el.setAttribute('role', 'button')
    el.tabIndex = -1
    el.style.display = 'inline-flex'
    el.style.alignItems = 'center'
    el.style.gap = '4px'
    el.style.height = '20px'
    el.style.padding = spec.kind === 'mention' ? '0 6px 0 4px' : '0 6px'
    el.style.verticalAlign = '-4px'
    el.style.borderRadius = 'var(--dsw-radius-6)'
    el.style.background = 'var(--dsw-state-selected)'
    el.style.color = 'var(--dsw-text-1)'
    el.style.fontSize = 'var(--dsw-font-size-13)'
    el.style.fontWeight = 'var(--dsw-font-weight-medium)'
    el.style.lineHeight = '20px'
    el.style.userSelect = 'none'
    el.style.cursor = 'pointer'
    if (spec.kind === 'task' || spec.kind === 'date') el.style.fontVariantNumeric = 'tabular-nums'
  }
  el.appendChild(makeChipLeading(spec, theme))
  el.appendChild(document.createTextNode(spec.label))
  return el
}

function createFormatElement(fmt: InlineFormatSpec): HTMLElement {
  const tag = fmt.kind === 'bold' ? 'strong' : fmt.kind === 'italic' ? 'em' : fmt.kind === 'strike' ? 'del' : 'code'
  const el = document.createElement(tag)
  el.dataset.fmtOpen = fmt.open
  el.dataset.fmtClose = fmt.close
  if (fmt.kind === 'code') {
    el.style.padding = '1px 5px'
    el.style.borderRadius = 'var(--dsw-radius-4)'
    el.style.background = 'var(--dsw-bg-raised)'
    el.style.fontFamily = 'var(--dsw-font-mono, monospace)'
    el.style.fontSize = '0.9em'
  }
  el.textContent = fmt.inner
  return el
}

function chipSignature(segments: readonly InlineSegment[], theme: LabTheme, renderInlineChip?: ((token: InlineRefToken) => InlineChipSpec)  ): string {
  const parts: string[] = [theme]
  for (const seg of segments) {
    if (seg.format) {
      parts.push(`fmt:${seg.format.kind}:${seg.format.inner}`)
      continue
    }
    if (!seg.token) continue
    const spec = renderInlineChip?.(seg.token)
    parts.push(`${seg.token.raw}:${spec?.label ?? seg.token.label}:${spec?.title ?? ''}:${spec?.accent ? '1' : '0'}:${spec?.avatarKind ?? ''}:${spec?.avatarSeed ?? ''}:${spec?.iconEmoji ?? ''}:${spec?.iconImage ?? ''}:${spec?.iconColor ?? ''}`)
  }
  return parts.join('|')
}

interface EntityPortalMount {
  readonly key: string
  readonly container: HTMLSpanElement
  readonly token: InlineRefToken
  /** Entity kind and id of the token, present on every token that gets a mount. */
  readonly kind: string
  readonly id: string
}

function createEntityMountElement(token: InlineRefToken): HTMLSpanElement {
  const el = document.createElement('span')
  el.contentEditable = 'false'
  el.setAttribute('contenteditable', 'false')
  el.dataset.inlineChip = ''
  el.dataset.inlineRaw = token.raw
  el.dataset.inlineKind = token.kind
  el.dataset.inlineTarget = token.target
  el.dataset.inlineLabel = token.label
  if (token.entityKind !== undefined) el.dataset.entityKind = token.entityKind
  if (token.entityId !== undefined) el.dataset.entityId = token.entityId
  if (token.spaceId !== undefined) el.dataset.entitySpaceId = token.spaceId
  if (token.anchor !== undefined) el.dataset.entityAnchor = token.anchor
  el.style.display = 'inline-flex'
  el.style.alignItems = 'center'
  el.style.userSelect = 'none'
  return el
}

function syncRichDom(
  el: HTMLElement,
  segments: readonly InlineSegment[],
  theme: LabTheme,
  renderInlineChip?: ((token: InlineRefToken) => InlineChipSpec),
): EntityPortalMount[] {
  const frag = document.createDocumentFragment()
  const mounts: EntityPortalMount[] = []
  if (segments.length > 0 && segments[0]!.token !== null) {
    frag.appendChild(document.createTextNode('\u200B'))
  }
  for (let idx = 0; idx < segments.length; idx += 1) {
    const seg = segments[idx]!
    if (seg.token) {
      if (seg.token.entityKind !== undefined && seg.token.entityId !== undefined) {
        const container = createEntityMountElement(seg.token)
        frag.appendChild(container)
        mounts.push({
          key: `ent-${idx}-${seg.token.entityKind}-${seg.token.entityId}`,
          container,
          token: seg.token,
          kind: seg.token.entityKind,
          id: seg.token.entityId,
        })
      } else {
        frag.appendChild(createChipElement(seg.token, theme, renderInlineChip))
      }
    } else if (seg.format) {
      frag.appendChild(createFormatElement(seg.format))
    } else {
      frag.appendChild(document.createTextNode(seg.text))
    }
  }
  if (segments.length > 0 && segments[segments.length - 1]!.token !== null) {
    frag.appendChild(document.createTextNode('\u200B'))
  }
  el.textContent = ''
  el.appendChild(frag)
  el.dataset.chipSig = chipSignature(segments, theme, renderInlineChip)
  el.dataset.synced = '1'
  return mounts
}

/**
 * Scroll only the trigger popup container so its active `[data-active="true"]` option stays visible.
 * Uses direct `container.scrollTop` math instead of `Element.scrollIntoView` to never scroll outer ancestors.
 */
function scrollActiveOptionIntoView(container: HTMLElement | null): void {
  if (container === null) return
  const active = container.querySelector<HTMLElement>('[data-active="true"]')
  if (active === null) return
  const pad = 4
  const cRect = container.getBoundingClientRect()
  const aRect = active.getBoundingClientRect()
  if (cRect.height > 0 && aRect.height > 0) {
    const relTop = aRect.top - cRect.top + container.scrollTop
    const relBottom = aRect.bottom - cRect.top + container.scrollTop
    if (relTop < container.scrollTop + pad) {
      container.scrollTop = Math.max(0, relTop - pad)
    } else if (relBottom > container.scrollTop + container.clientHeight - pad) {
      container.scrollTop = relBottom - container.clientHeight + pad
    }
    return
  }
  const top = active.offsetTop
  const bottom = top + active.offsetHeight
  if (top < container.scrollTop + pad) {
    container.scrollTop = Math.max(0, top - pad)
  } else if (bottom > container.scrollTop + container.clientHeight - pad) {
    container.scrollTop = bottom - container.clientHeight + pad
  }
}

function nodeMarkdownLength(node: Node): number {
  if (node.nodeType === Node.TEXT_NODE) return (node.textContent ?? '').replace(/\u200B/g, '').length
  if (node.nodeType === Node.ELEMENT_NODE) {
    const el = node as HTMLElement
    if (el.dataset.inlineRaw !== undefined) return el.dataset.inlineRaw.length
    let sum = 0
    for (const child of el.childNodes) sum += nodeMarkdownLength(child)
    if (el.dataset.fmtOpen !== undefined && el.dataset.fmtClose !== undefined && sum > 0) {
      return el.dataset.fmtOpen.length + sum + el.dataset.fmtClose.length
    }
    return sum
  }
  return 0
}

const rowOf = (n: Node | null) => (n instanceof Element ? n : n?.parentElement)?.closest<HTMLElement>('[data-be-row]') ?? null
const textOf = (row: HTMLElement) => row.querySelector<HTMLElement>('[data-be-text]')
// Editors nested inside a block (columns, callouts) reuse block ids, so a lookup names this editor's own rows only.
/** Drag payload of whole blocks, read by the editor around the one they leave. */
const BLOCKS_MIME = 'application/x-orsus-blocks'
/** Whether the surrounding editor took the blocks of the running drag; one pointer drags at a time. */
let draggedBlocksTaken = false
const ownRow = (id: string) => `:scope > [data-be-row][data-id="${id}"]`
const ownText = (id: string) => `${ownRow(id)} > [data-be-text]`
const LIST_KINDS: readonly string[] = ['bullet', 'num', 'todo']
const TOGGLE_HEADING_RE = /^toggle_h[123]$/
/** Chinese keyboards type `、` on the slash key; at the start of a line it opens the block menu too. */
const IDEOGRAPHIC_SLASH_RE = /^、([a-zA-Z0-9\u4e00-\u9fff _-]{0,32})$/
const PASTE_MODES: readonly PasteUrlMode[] = ['url', 'mention', 'preview', 'bookmark', 'embed']
/** Without a host that builds cards, only the two modes the editor can carry out are offered. */
const PLAIN_PASTE_MODES: readonly PasteUrlMode[] = ['url', 'mention']

/** Wrap the range in a mark, or remove the mark when the range already carries it. */
function toggleMark(text: string, from: number, to: number, mark: string): { text: string; end: number } {
  const pre = text.slice(0, from), mid = text.slice(from, to), post = text.slice(to)
  const n = mark.length
  // A lone `*` beside `**` belongs to the bold pair.
  const outer = pre.endsWith(mark) && post.startsWith(mark) && !(mark === '*' && pre.endsWith('**') && !pre.endsWith('***'))
  if (outer) return { text: `${pre.slice(0, -n)}${mid}${post.slice(n)}`, end: from - n + mid.length }
  const inner = mid.length > n * 2 && mid.startsWith(mark) && mid.endsWith(mark) && !(mark === '*' && mid.startsWith('**') && !mid.startsWith('***'))
  if (inner) return { text: `${pre}${mid.slice(n, -n)}${post}`, end: from + mid.length - n * 2 }
  return { text: `${pre}${mark}${mid}${mark}${post}`, end: from + mid.length + n * 2 }
}
/** Word and Excel put a picture of the copied text beside the text itself; the text is what was copied. */
const carriesText = (data: DataTransfer): boolean => data.getData('text/plain').trim() !== '' && data.getData('text/html').trim() !== ''
const inSpecial = (n: EventTarget | Node | null, editorRoot?: HTMLElement | null) => {
  const el = n instanceof Element ? n : (n as Node | null)?.parentElement
  const special = el?.closest('[data-be-special]')
  if (special == null) return false
  return editorRoot == null ? true : editorRoot.contains(special)
}

function pos(node: Node, off: number): { id: string; offset: number } | null {
  const row = rowOf(node); const te = row && textOf(row); if (!row || !te) return null
  if (!hasRichDom(te)) {
    const r = document.createRange(); r.selectNodeContents(te)
    let offset = 0
    try { r.setEnd(node, off); offset = r.toString().replace(/\u200B/g, '').length } catch (error) { void error; offset = 0 }
    return { id: row.dataset.id!, offset }
  }
  let offset = 0
  let found = false
  const walk = (cur: Node): void => {
    if (found) return
    if (cur === node) {
      if (cur.nodeType === Node.TEXT_NODE) {
        offset += (cur.textContent ?? '').slice(0, off).replace(/\u200B/g, '').length
      } else {
        const el = cur as HTMLElement
        if (el.dataset?.fmtOpen !== undefined && off > 0) offset += el.dataset.fmtOpen.length
        const limit = Math.min(off, cur.childNodes.length)
        for (let i = 0; i < limit; i += 1) offset += nodeMarkdownLength(cur.childNodes[i]!)
        if (el.dataset?.fmtClose !== undefined && off >= cur.childNodes.length && cur.childNodes.length > 0) offset += el.dataset.fmtClose.length
      }
      found = true
      return
    }
    if (cur.nodeType === Node.TEXT_NODE) {
      offset += (cur.textContent ?? '').replace(/\u200B/g, '').length
      return
    }
    if (cur.nodeType === Node.ELEMENT_NODE) {
      const el = cur as HTMLElement
      if (el.dataset.inlineRaw !== undefined) {
        if (el.contains(node)) {
          if (off > 0) offset += el.dataset.inlineRaw.length
          found = true
          return
        }
        offset += el.dataset.inlineRaw.length
        return
      }
      const isFmt = el.dataset.fmtOpen !== undefined && el.dataset.fmtClose !== undefined
      if (isFmt) offset += el.dataset.fmtOpen!.length
      for (const child of el.childNodes) {
        walk(child)
        if (found) return
      }
      if (isFmt) offset += el.dataset.fmtClose!.length
    }
  }
  walk(te)
  return { id: row.dataset.id!, offset }
}

function selection() { const s = getSelection(); if (!s || !s.rangeCount) return null; const r = s.getRangeAt(0); const a = pos(r.startContainer, r.startOffset), b = pos(r.endContainer, r.endOffset); return a && b ? { a, b, collapsed: s.isCollapsed } : null }

function domOffsetInTextNode(txt: string, rawOffset: number): number {
  let seen = 0
  for (let i = 0; i < txt.length; i += 1) {
    if (seen >= rawOffset) return i
    if (txt[i] !== '\u200B') seen += 1
  }
  return txt.length
}

function place(id: string, offset: number, root: HTMLElement) {
  const te = root.querySelector<HTMLElement>(ownText(id))
  if (!te) return
  te.focus()
  const r = document.createRange()
  if (!hasRichDom(te)) {
    const w = document.createTreeWalker(te, NodeFilter.SHOW_TEXT); let left = offset; let n = w.nextNode()
    while (n) { const len = n.textContent!.length; if (left <= len) { r.setStart(n, left); r.collapse(true); const s = getSelection(); s?.removeAllRanges(); s?.addRange(r); return } left -= len; n = w.nextNode() }
    r.selectNodeContents(te); r.collapse(false); const s = getSelection(); s?.removeAllRanges(); s?.addRange(r)
    return
  }
  let left = offset
  for (let idx = 0; idx < te.childNodes.length; idx += 1) {
    const child = te.childNodes[idx]!
    if (child.nodeType === Node.TEXT_NODE) {
      const txt = child.textContent ?? ''
      const rawLen = txt.replace(/\u200B/g, '').length
      if (left <= rawLen) {
        r.setStart(child, domOffsetInTextNode(txt, left))
        r.collapse(true)
        const s = getSelection(); s?.removeAllRanges(); s?.addRange(r)
        return
      }
      left -= rawLen
    } else if (child.nodeType === Node.ELEMENT_NODE) {
      const el = child as HTMLElement
      const rawLen = el.dataset.inlineRaw !== undefined ? el.dataset.inlineRaw.length : nodeMarkdownLength(el)
      if (left === 0) {
        r.setStart(te, idx); r.collapse(true)
        const s = getSelection(); s?.removeAllRanges(); s?.addRange(r)
        return
      }
      if (el.dataset.fmtOpen !== undefined && left < rawLen) {
        const innerOff = Math.max(0, left - el.dataset.fmtOpen.length)
        const firstText = el.firstChild
        if (firstText && firstText.nodeType === Node.TEXT_NODE) {
          r.setStart(firstText, Math.min(innerOff, (firstText.textContent ?? '').length))
        } else {
          r.setStart(el, 0)
        }
        r.collapse(true)
        const s = getSelection(); s?.removeAllRanges(); s?.addRange(r)
        return
      }
      if (left <= rawLen) {
        const next = te.childNodes[idx + 1]
        if (next && next.nodeType === Node.TEXT_NODE) r.setStart(next, next.textContent?.startsWith('\u200B') ? 1 : 0)
        else r.setStart(te, idx + 1)
        r.collapse(true)
        const s = getSelection(); s?.removeAllRanges(); s?.addRange(r)
        return
      }
      left -= rawLen
    }
  }
  r.selectNodeContents(te); r.collapse(false); const s = getSelection(); s?.removeAllRanges(); s?.addRange(r)
}

function defaultObjectIcon(kind: EditorObjectKind): LucideIcon {
  switch (kind) {
    case 'person': return User
    case 'page': return FileText
    case 'task': return CheckSquare
    case 'file': return File
    case 'date': return CalendarDays
  }
}

function objectCategoryLabel(kind: EditorObjectKind, labels?: ObjectPickerLabels): string | undefined {
  if (!labels) return undefined
  switch (kind) {
    case 'person': return labels.people
    case 'page': return labels.pages
    case 'task': return labels.tasks
    case 'file': return labels.files
    case 'date': return labels.dates
  }
}

/**
 * Document editor with no field chrome. Per-block contentEditable prose with atomic inline reference chips, categorized object picker, and IME safety.
 * Enter splits (lists continue; an empty list item becomes text), Backspace at the start turns a block into text or merges it into the previous one, markdown shortcuts convert at the start of a line (`#` `##` `###` `-` `*` `[]` `>` and a triple backtick), `/` opens the block menu, `@` opens the categorized object picker.
 * Hover reveals only a gutter (no row fill) outside the column: + inserts a block below, the grip drags to reorder and opens a menu (turn into, duplicate, delete). The placeholder shows only on the focused empty line. Place it inside a `PageFrame` so the gutter has room in the page padding.
 */
export function BlockEditor({ beside, onDraggedOut, value, onChange, readOnly, placeholder, special, extraItems, slashItems, slashSectionLabels, initialSlashOpen, marks, onMarkClick, onRange, renderInlineChip, onClickRef, objects, objectLabels, wikilinkItems, mentionItems, onCommentSelection, formatLabels, onPasteUrl, onPasteBlocks, onFiles, flushRef }: { /** Optional handle allowing the owning page to flush an active DOM composition before leaving or saving. */ flushRef?: { current: (() => void) | null } | undefined; /** Makes side-by-side columns when blocks are dropped on the left or right edge of another; `make` returns the block that replaces `target`, or null when these cannot stand side by side. An editor with it also takes blocks dragged out of an editor nested in it. */ beside?: { readonly label: string; readonly make: (moved: readonly Block[], target: Block, side: 'left' | 'right') => Block | null } | undefined; /** Receives the blocks that stay after some were dragged out into the surrounding page. */ onDraggedOut?: ((rest: Block[]) => void) | undefined; /** Turns a paste with structure (web page, Word, Markdown) into blocks; null keeps the plain-text paste. */ onPasteBlocks?: ((data: DataTransfer) => Block[] | null) | undefined; /** Receives pasted or dropped files and the block they follow. */ onFiles?: ((files: File[], afterId: string | null) => void) | undefined; /** Inline comment marks drawn with the CSS Custom Highlight API `dx-comment` (no DOM changes); detached marks are skipped. */ marks?: EditorMark[] | undefined; onMarkClick?: ((id: string) => void) | undefined; /** Reports the current non-collapsed text selection inside one block (or null), so a comment can anchor to it. */ onRange?: ((r: { block: string; from: number; to: number; quote: string } | null) => void) | undefined; /** Opens the slash menu once on mount (deep link for screenshots and flows): appends an empty paragraph containing "/" and focuses it, exactly the state typing "/" produces. */ initialSlashOpen?: boolean | undefined; value: Block[]; onChange: (b: Block[]) => void; readOnly?: boolean | undefined; placeholder?: string | undefined; /** Renders non-text blocks (table, database view, intro). Output is non-editable. */ special?: ((b: Block) => ReactNode) | undefined; /** Extra slash-menu entries that create special blocks or open the object picker. */ extraItems?: SlashItem[] | undefined; /** Complete custom slash-menu item list with optional sections, descriptions, and multi-word aliases. */ slashItems?: SlashItem[] | undefined; /** Localized headings for the 4 Notion slash-menu sections. */ slashSectionLabels?: SlashSectionLabels | undefined; /** Optional customizer for atomic inline reference chips inside editable prose blocks. */ renderInlineChip?: ((token: InlineRefToken) => InlineChipSpec) | undefined; /** Called when clicking an atomic inline reference chip inside a prose block. */ onClickRef?: ((token: InlineRefToken) => void) | undefined; /** Categorized workspace objects offered by `@` and object slash commands (`/mention`, `/page`, `/task`, `/file`, `/date`). */ objects?: readonly EditorObjectItem[] | undefined; /** Localized category headings for the categorized object picker. */ objectLabels?: ObjectPickerLabels | undefined; /** Docs/databases offered by `[[` wikilink autocomplete. */ wikilinkItems?: readonly WikilinkCandidate[] | undefined; /** People/agents offered by `@` mention autocomplete when `objects` is omitted. */ mentionItems?: readonly MentionCandidate[] | undefined; /** Triggered from the floating selection toolbar's Comment button. */ onCommentSelection?: ((r: { block: string; from: number; to: number; quote: string }) => void) | undefined; /** Localized aria labels for the floating selection formatting toolbar. */ formatLabels?: FormatToolbarLabels | undefined; /** Called when the user selects a presentation mode from the URL-paste popover (`url`, `mention`, `preview`, `bookmark`, `embed`). */ onPasteUrl?: ((action: PasteUrlAction) => void) | undefined }) {
  const t = useLabT()
  const theme = useLabTheme()
  const entitySurface = useEntitySurface()
  const root = useRef<HTMLDivElement>(null)
  const slashListRef = useRef<HTMLDivElement>(null)
  const wikiListRef = useRef<HTMLDivElement>(null)
  const mentionListRef = useRef<HTMLDivElement>(null)
  const emojiListRef = useRef<HTMLDivElement>(null)
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null)
  const hoverLockRef = useRef<{ active: boolean; x: number | null; y: number | null }>({ active: false, x: null, y: null })
  useEffect(() => {
    const trackPointer = (event: MouseEvent) => {
      lastPointerRef.current = { x: event.clientX, y: event.clientY }
    }
    window.addEventListener('mousemove', trackPointer, { passive: true })
    return () => { window.removeEventListener('mousemove', trackPointer) }
  }, [])
  const lockHoverForKeyboard = useCallback(() => {
    const pt = lastPointerRef.current
    hoverLockRef.current = { active: true, x: pt?.x ?? null, y: pt?.y ?? null }
  }, [])
  const acceptPointerHover = useCallback((e: React.MouseEvent): boolean => {
    const x = e.clientX
    const y = e.clientY
    lastPointerRef.current = { x, y }
    const lock = hoverLockRef.current
    if (!lock.active) return true
    if (e.nativeEvent.isTrusted && e.nativeEvent.movementX === 0 && e.nativeEvent.movementY === 0) return false
    if (lock.x === null || lock.y === null) {
      hoverLockRef.current = { active: true, x, y }
      return false
    }
    if (Math.hypot(x - lock.x, y - lock.y) < 4) return false
    lock.active = false
    return true
  }, [])
  const req = useRef<{ id: string; offset: number; slash?: boolean | undefined; picker?: EditorObjectKind | 'all' | undefined; pickerStart?: number | undefined; injectedAt?: boolean | undefined } | null>(null)
  const composingRef = useRef(false)
  const composingTargetRef = useRef<HTMLElement | null>(null)
  const [focusId, setFocusId] = useState<string | null>(null)
  const [slash, setSlash] = useState<{ id: string; start: number; end: number; x: number; y: number; q: string; i: number } | null>(null)
  const [wikiPop, setWikiPop] = useState<{ id: string; start: number; end: number; x: number; y: number; q: string; i: number } | null>(null)
  const [mentionPop, setMentionPop] = useState<{ id: string; start: number; end: number; x: number; y: number; q: string; i: number; filterKind?: EditorObjectKind | undefined; injectedAt?: boolean | undefined } | null>(null)
  const [emojiPop, setEmojiPop] = useState<{ id: string; start: number; end: number; x: number; y: number; q: string; i: number } | null>(null)
  const [pasteUrlPop, setPasteUrlPop] = useState<{ id: string; url: string; start: number; end: number; x: number; y: number; i?: number | undefined } | null>(null)
  const [linkPop, setLinkPop] = useState<{ block: string; from: number; to: number; x: number; y: number; url: string } | null>(null)
  const [picked, setPicked] = useState<readonly string[]>([])
  const pickAnchor = useRef<string | null>(null)
  const hooks = useRef({ onPasteBlocks, onFiles }); hooks.current = { onPasteBlocks, onFiles }
  const [selBar, setSelBar] = useState<{ block: string; from: number; to: number; quote: string; x: number; y: number } | null>(null)
  const [drag, setDrag] = useState<string | null>(null); const [drop, setDrop] = useState<{ id: string; after: boolean; side?: 'left' | 'right' | undefined } | null>(null)
  const v = useRef(value); v.current = value
  const markRef = useRef(marks); markRef.current = marks; const rangeCb = useRef(onRange); rangeCb.current = onRange
  const popRef = useRef({ slash, wikiPop, mentionPop, emojiPop, pasteUrlPop, selBar }); popRef.current = { slash, wikiPop, mentionPop, emojiPop, pasteUrlPop, selBar }

  useLayoutEffect(() => {
    const cssHl = typeof CSS === 'undefined' ? undefined : CSS as typeof CSS & { highlights?: Map<string, unknown> | undefined }
    const Hl = (window as Window & { Highlight?: new (...r: Range[]) => unknown }).Highlight
    if (!cssHl?.highlights || !Hl || !root.current || marks === undefined) return
    const ranges = (marks ?? []).filter(m => !m.detached).map(m => rangeIn(root.current!, m.block, m.from, m.to)).filter((r): r is Range => !!r)
    cssHl.highlights.set('dx-comment', new Hl(...ranges))
    return () => { cssHl.highlights?.delete('dx-comment') }
  })

  useEffect(() => {
    const on = () => {
      const s = selection(); const el = root.current
      if (!s || s.collapsed || !el?.contains(getSelection()!.anchorNode) || inSpecial(getSelection()!.anchorNode, el)) {
        rangeCb.current?.(null)
        setSelBar(null)
        return
      }
      const te = el.querySelector<HTMLElement>(ownText(s.a.id))
      if (!te) { rangeCb.current?.(null); setSelBar(null); return }
      const txt = readBlockMarkdown(te)
      const to = s.b.id === s.a.id ? s.b.offset : txt.length
      if (to <= s.a.offset) { rangeCb.current?.(null); setSelBar(null); return }
      const range = { block: s.a.id, from: s.a.offset, to, quote: txt.slice(s.a.offset, to) }
      rangeCb.current?.(range)
      if (!readOnly && s.a.id === s.b.id) {
        const blk = v.current.find(x => x.id === s.a.id)
        if (blk && blk.type !== 'code' && PROSE_KINDS.includes(blk.type)) {
          const rect = getSelection()!.getRangeAt(0).getBoundingClientRect?.()
          if (rect && (rect.width > 0 || rect.height > 0)) {
            setSelBar({ ...range, x: rect.left + rect.width / 2, y: Math.max(8, rect.top - 40) })
          } else {
            setSelBar(null)
          }
        } else {
          setSelBar(null)
        }
      } else {
        setSelBar(null)
      }
    }
    document.addEventListener('selectionchange', on); return () => { document.removeEventListener('selectionchange', on) }
  }, [readOnly])

  const commit = useCallback((next: Block[], focus?: { id: string; offset: number; slash?: boolean | undefined; picker?: EditorObjectKind | 'all' | undefined; pickerStart?: number | undefined; injectedAt?: boolean | undefined }) => {
    req.current = focus ?? null
    if (focus) setFocusId(focus.id)
    onChange(next)
  }, [onChange])

  const dismissMentionPop = useCallback(() => {
    const cur = popRef.current.mentionPop
    setMentionPop(null)
    if (cur?.injectedAt) {
      const b = v.current.find(x => x.id === cur.id)
      if (b && b.text[cur.start] === '@') {
        const nextText = `${b.text.slice(0, cur.start)}${b.text.slice(cur.end)}`
        commit(v.current.map(x => (x.id === cur.id ? { ...x, text: nextText } : x)), { id: cur.id, offset: cur.start })
      }
    }
  }, [commit])

  const caretRect = useCallback((blockId: string) => {
    const sel = getSelection()
    const r = sel && sel.rangeCount ? sel.getRangeAt(0).getBoundingClientRect?.() ?? null : null
    const rowR = root.current?.querySelector(ownRow(blockId))?.getBoundingClientRect?.()
    return {
      x: (r && (r.width || r.height) ? r.left : rowR?.left ?? 0),
      y: (r && (r.width || r.height) ? r.bottom : rowR?.bottom ?? 0) + 4,
    }
  }, [])

  const anyPopOpen = slash !== null || wikiPop !== null || mentionPop !== null || emojiPop !== null || pasteUrlPop !== null || selBar !== null || linkPop !== null || picked.length > 0
  useEffect(() => {
    if (!anyPopOpen) return
    const closeAll = () => { setSlash(null); setWikiPop(null); dismissMentionPop(); setEmojiPop(null); setPasteUrlPop(null); setSelBar(null); setLinkPop(null); setPicked([]) }
    const closeOnOutsidePointer = (e: Event) => {
      const target = e.target as HTMLElement | null
      // The gutter keeps a block selection, to drag it or to open its menu.
      if (target?.closest?.('[data-popover-portal]') || target?.closest?.('[data-be-gutter], [role="menu"]')) return
      closeAll()
    }
    const updatePositionOnScroll = (e: Event) => {
      const target = e.target as HTMLElement | null
      if (target?.closest?.('[data-popover-portal]')) return
      const cur = popRef.current
      if (cur.slash !== null) {
        const pt = caretRect(cur.slash.id)
        setSlash(prev => (prev === null ? null : { ...prev, x: pt.x, y: pt.y }))
      }
      if (cur.wikiPop !== null) {
        const pt = caretRect(cur.wikiPop.id)
        setWikiPop(prev => (prev === null ? null : { ...prev, x: pt.x, y: pt.y }))
      }
      if (cur.mentionPop !== null) {
        const pt = caretRect(cur.mentionPop.id)
        setMentionPop(prev => (prev === null ? null : { ...prev, x: pt.x, y: pt.y }))
      }
      if (cur.emojiPop !== null) {
        const pt = caretRect(cur.emojiPop.id)
        setEmojiPop(prev => (prev === null ? null : { ...prev, x: pt.x, y: pt.y }))
      }
      if (cur.pasteUrlPop !== null) {
        const pt = caretRect(cur.pasteUrlPop.id)
        setPasteUrlPop(prev => (prev === null ? null : { ...prev, x: pt.x, y: pt.y }))
      }
      if (cur.selBar !== null) {
        const sel = getSelection()
        const rect = sel && sel.rangeCount > 0 ? sel.getRangeAt(0).getBoundingClientRect?.() : null
        if (rect && (rect.width > 0 || rect.height > 0)) {
          setSelBar(prev => (prev === null ? null : { ...prev, x: rect.left + rect.width / 2, y: Math.max(8, rect.top - 40) }))
        }
      }
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isComposingKey(e)) {
        e.preventDefault()
        e.stopPropagation()
        closeAll()
      }
    }
    document.addEventListener('pointerdown', closeOnOutsidePointer, true)
    document.addEventListener('keydown', onKey, true)
    window.addEventListener('scroll', updatePositionOnScroll, true)
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsidePointer, true)
      document.removeEventListener('keydown', onKey, true)
      window.removeEventListener('scroll', updatePositionOnScroll, true)
    }
  }, [anyPopOpen, dismissMentionPop, caretRect])

  const ALL: SlashItem[] = slashItems
    ? slashItems
    : extraItems
      ? [
        ...SLASH.map(s => extraItems.find(e => e.type === s.type) ?? s),
        ...extraItems.filter(e => !SLASH.some(s => s.type === e.type)),
      ]
      : SLASH
  const slashLabel = (s: SlashItem): string => s.label ?? (s.labelKey ? t(s.labelKey) : s.type.slice(0, 1).toUpperCase() + s.type.slice(1))
  const updateText = (id: string, text: string) => v.current.map(b => (b.id === id ? { ...b, text } : b))
  const phOf = (b: Block) => (b.type === 'callout' ? t('writeANote') : b.type === 'toggle' ? t('toggleTitle') : b.type === 'bullet' || b.type === 'num' ? t('listItem') : b.type === 'todo' ? t('toDo') : b.type === 'h1' ? t('heading') : b.type === 'h2' ? t('heading2') : b.type === 'h3' ? t('heading3') : b.type === 'h4' ? t('heading3').replace('3', '4') : b.type === 'code' ? t('code') : b.type === 'quote' ? t('quote') : (placeholder ?? t('typeForBlocks')))

  const hasObjects = objects !== undefined && objects.length > 0
  const syncSlash = useCallback(() => {
    if (composingRef.current) return
    const s = selection(); if (!s || !s.collapsed) { setSlash(null); setWikiPop(null); setMentionPop(null); setEmojiPop(null); return }
    const b = v.current.find(x => x.id === s.a.id)
    if (!b || b.type === 'code') { setSlash(null); setWikiPop(null); setMentionPop(null); setEmojiPop(null); return }
    const te = root.current?.querySelector<HTMLElement>(ownText(b.id))
    const liveText = te ? readBlockMarkdown(te) : b.text
    const before = liveText.slice(0, s.a.offset)
    const m = SLASH_TRIGGER_RE.exec(before) ?? IDEOGRAPHIC_SLASH_RE.exec(before)
    if (m) {
      const slashOffset = before.length - m[1]!.length - 1
      const pt = caretRect(b.id)
      setSlash(cur => ({ id: b.id, start: slashOffset, end: s.a.offset, x: pt.x, y: pt.y, q: m[1]!, i: cur?.id === b.id ? cur.i : 0 }))
      setWikiPop(null); setMentionPop(null); setEmojiPop(null)
      return
    }
    setSlash(null)
    const wm = wikilinkItems && wikilinkItems.length > 0 ? /\[\[([^[\]\n]{0,40})$/.exec(before) : null
    if (wm) {
      const pt = caretRect(b.id)
      setWikiPop(cur => ({ id: b.id, start: wm.index, end: s.a.offset, x: pt.x, y: pt.y, q: wm[1]!, i: cur?.id === b.id ? cur.i : 0 }))
      setMentionPop(null); setEmojiPop(null)
      return
    }
    setWikiPop(null)
    const hasMentionSource = hasObjects || (mentionItems !== undefined && mentionItems.length > 0)
    const mm = hasMentionSource ? MENTION_TRIGGER_RE.exec(before) : null
    if (mm) {
      const pt = caretRect(b.id)
      const atOffset = before.lastIndexOf('@')
      setMentionPop(cur => ({
        id: b.id,
        start: atOffset,
        end: s.a.offset,
        x: pt.x,
        y: pt.y,
        q: mm[1]!,
        i: cur?.id === b.id ? cur.i : 0,
        filterKind: cur?.id === b.id && cur.start === atOffset ? cur.filterKind : undefined,
        injectedAt: cur?.id === b.id && cur.start === atOffset ? cur.injectedAt : undefined,
      }))
      setEmojiPop(null)
      return
    }
    setMentionPop(null)
    const em = EMOJI_TRIGGER_RE.exec(before)
    if (em) {
      const colonOffset = before.lastIndexOf(':')
      const pt = caretRect(b.id)
      setEmojiPop(cur => ({ id: b.id, start: colonOffset, end: s.a.offset, x: pt.x, y: pt.y, q: em[1]!, i: cur?.id === b.id ? cur.i : 0 }))
      return
    }
    setEmojiPop(null)
  }, [wikilinkItems, mentionItems, hasObjects, caretRect])

  // Best match first, so that Enter takes the entry named by the query and not a looser letter match.
  const slashNeedle = slash?.q.trim().toLowerCase() ?? ''
  const slashRank = (s: SlashItem): number => slashLabel(s).toLowerCase().startsWith(slashNeedle) ? 0
    : [slashLabel(s), s.type, s.md ?? '', ...(s.keywords ?? [])].some(text => text.toLowerCase().includes(slashNeedle)) ? 1 : 2
  const matchedSlash = slash
    ? ALL.filter(s => matchesSlashQuery(s, slashLabel(s), slash.q)).sort((a, b) => slashRank(a) - slashRank(b))
    : []
  const hasSlashSections = matchedSlash.some(s => s.section !== undefined)
  const slashGroups: Array<{ section: SlashSection; items: SlashItem[] }> = []
  const items: SlashItem[] = []
  if (hasSlashSections) {
    for (const sec of SLASH_SECTION_ORDER) {
      const grp = matchedSlash.filter(s => (s.section ?? 'basic') === sec)
      if (grp.length > 0) slashGroups.push({ section: sec, items: grp })
    }
    slashGroups.sort((a, b) => Math.min(...a.items.map(slashRank)) - Math.min(...b.items.map(slashRank)))
    for (const group of slashGroups) items.push(...group.items)
  } else {
    items.push(...matchedSlash)
  }
  const wikiMatches = wikiPop && wikilinkItems
    ? wikilinkItems.filter(w => w.title.toLowerCase().includes(wikiPop.q.toLowerCase())).slice(0, 8)
    : []

  const objectGroups: Array<{ kind: EditorObjectKind; items: EditorObjectItem[] }> = []
  const flatObjectMatches: EditorObjectItem[] = []
  if (mentionPop && hasObjects) {
    const q = mentionPop.q.trim().toLowerCase()
    const kinds = mentionPop.filterKind ? [mentionPop.filterKind] : OBJECT_KIND_ORDER
    const perKindLimit = mentionPop.filterKind || q !== '' ? 8 : 4
    for (const kind of kinds) {
      const group = objects
        .filter(item => item.kind === kind && (q === '' || item.label.toLowerCase().includes(q) || (item.subtitle?.toLowerCase().includes(q) ?? false)))
        .slice(0, perKindLimit)
      if (group.length > 0) {
        objectGroups.push({ kind, items: group })
        flatObjectMatches.push(...group)
      }
    }
  }
  const mentionMatches = mentionPop && !hasObjects && mentionItems
    ? mentionItems.filter(m => m.name.toLowerCase().includes(mentionPop.q.toLowerCase())).slice(0, 8)
    : []

  const emojiMatches: readonly EmojiCatalogItem[] = emojiPop ? searchEmojiCatalog(emojiPop.q, 24) : []

  const slashIdx = items.length > 0 ? Math.min(slash?.i ?? 0, items.length - 1) : 0
  const wikiIdx = wikiMatches.length > 0 ? Math.min(wikiPop?.i ?? 0, wikiMatches.length - 1) : 0
  const mentionCount = hasObjects ? flatObjectMatches.length : mentionMatches.length
  const mentionIdx = mentionCount > 0 ? Math.min(mentionPop?.i ?? 0, mentionCount - 1) : 0
  const emojiIdx = emojiMatches.length > 0 ? Math.min(emojiPop?.i ?? 0, emojiMatches.length - 1) : 0

  useLayoutEffect(() => {
    if (slash !== null) scrollActiveOptionIntoView(slashListRef.current)
  }, [slash?.id, slashIdx, slash?.q])

  useLayoutEffect(() => {
    if (wikiPop !== null) scrollActiveOptionIntoView(wikiListRef.current)
  }, [wikiPop?.id, wikiIdx, wikiPop?.q])

  useLayoutEffect(() => {
    if (mentionPop !== null) scrollActiveOptionIntoView(mentionListRef.current)
  }, [mentionPop?.id, mentionIdx, mentionPop?.q])

  useLayoutEffect(() => {
    if (emojiPop !== null) scrollActiveOptionIntoView(emojiListRef.current)
  }, [emojiPop?.id, emojiIdx, emojiPop?.q])

  const choose = (item: SlashItem) => {
    if (!slash) return
    const { id, start, end } = slash
    const type = item.type
    setSlash(null)
    const k = v.current.findIndex(b => b.id === id)
    if (k < 0) return
    const cur = v.current[k]!
    const beforeSlash = cur.text.slice(0, start)
    const afterSlash = cur.text.slice(end)
    if (item.pickerKind !== undefined) {
      const nextText = `${beforeSlash}@${afterSlash}`
      commit(updateText(id, nextText), { id, offset: start + 1, picker: item.pickerKind, pickerStart: start, injectedAt: true })
      return
    }
    const stripped = beforeSlash.endsWith(' ') && afterSlash.startsWith(' ')
      ? `${beforeSlash}${afterSlash.slice(1)}`
      : beforeSlash.endsWith(' ') && afterSlash === ''
        ? beforeSlash.slice(0, -1)
        : `${beforeSlash}${afterSlash}`
    if (item.onSelect !== undefined) {
      const handled = item.onSelect({ id, index: k, stripped, block: cur })
      if (handled !== false) return
    }
    if (!PROSE_KINDS.includes(type)) {
      const specialText = item.initial ?? (type === 'table' ? DEFAULT_TABLE_MD : '')
      const nb: Block = { id: newBlockId(), type: 'p', text: '' }
      if (stripped.trim() === '') {
        commit([...v.current.slice(0, k), { id, type, text: specialText }, nb, ...v.current.slice(k + 1)], { id: nb.id, offset: 0 })
      } else {
        const specialBlock: Block = { id: newBlockId(), type, text: specialText }
        commit([...v.current.slice(0, k), { ...cur, text: stripped }, specialBlock, nb, ...v.current.slice(k + 1)], { id: nb.id, offset: 0 })
      }
      return
    }
    const nextOffset = Math.min(start, stripped.length)
    commit(
      v.current.map(b => (b.id === id ? { ...b, type, text: stripped, checked: type === 'todo' ? false : undefined } : b)),
      { id, offset: nextOffset },
    )
  }
  const chooseWiki = (item: WikilinkCandidate) => {
    if (!wikiPop) return
    const { id, start, end } = wikiPop
    setWikiPop(null)
    const b = v.current.find(x => x.id === id); if (!b) return
    // Stored by id, so the link keeps its target and shows the present title after a rename.
    const label = item.title.replace(/[[\]\r\n]+/gu, ' ').trim()
    const inserted = `[${label}](orsus://${item.kind === 'db' ? 'db' : 'doc'}/${encodeURIComponent(item.id)}) `
    const nextText = `${b.text.slice(0, start)}${inserted}${b.text.slice(end)}`
    commit(updateText(id, nextText), { id, offset: start + inserted.length })
  }
  const chooseMention = (item: MentionCandidate) => {
    if (!mentionPop) return
    const { id, start, end } = mentionPop
    setMentionPop(null)
    const b = v.current.find(x => x.id === id); if (!b) return
    const inserted = `[${item.name}](mention:${item.id}) `
    const nextText = `${b.text.slice(0, start)}${inserted}${b.text.slice(end)}`
    commit(updateText(id, nextText), { id, offset: start + inserted.length })
  }
  const chooseObject = (item: EditorObjectItem) => {
    if (!mentionPop) return
    const { id, start, end } = mentionPop
    setMentionPop(null)
    const b = v.current.find(x => x.id === id); if (!b) return
    const inserted = `${item.markdown} `
    const nextText = `${b.text.slice(0, start)}${inserted}${b.text.slice(end)}`
    commit(updateText(id, nextText), { id, offset: start + inserted.length })
  }
  const chooseEmoji = (item: EmojiCatalogItem) => {
    if (!emojiPop) return
    const { id, start, end } = emojiPop
    setEmojiPop(null)
    const b = v.current.find(x => x.id === id); if (!b) return
    const inserted = `${item.emoji} `
    const nextText = `${b.text.slice(0, start)}${inserted}${b.text.slice(end)}`
    commit(updateText(id, nextText), { id, offset: start + inserted.length })
  }
  const choosePasteUrlMode = (mode: PasteUrlMode) => {
    if (!pasteUrlPop) return
    const { id, url, start, end } = pasteUrlPop
    setPasteUrlPop(null)
    if (onPasteUrl !== undefined) {
      onPasteUrl({ url, blockId: id, mode })
      return
    }
    if (mode === 'url') return
    const b = v.current.find(x => x.id === id)
    if (!b) return
    let label = url
    try { label = new URL(url).hostname.replace(/^www\./, '') } catch (err) { void err }
    const replacement = mode === 'mention' ? `[${label}](${url})` : url
    const nextText = `${b.text.slice(0, start)}${replacement}${b.text.slice(end)}`
    commit(updateText(id, nextText), { id, offset: start + replacement.length })
  }
  const pasteModes = onPasteUrl === undefined ? PLAIN_PASTE_MODES : PASTE_MODES
  const pasteIdx = Math.min(pasteUrlPop?.i ?? 0, pasteModes.length - 1)
  const applyLink = () => {
    if (!linkPop) return
    const { block, from, to, url } = linkPop
    setLinkPop(null)
    const b = v.current.find(x => x.id === block)
    const target = url.trim()
    if (!b || target === '' || /^(?:javascript|vbscript|data):/iu.test(target.replace(/[\u0000-\u0020]/gu, ''))) return
    const href = (/^[a-z][a-z0-9+.-]*:/i.test(target) ? target : `https://${target}`).replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/\s/g, '%20')
    const inserted = `[${b.text.slice(from, to)}](${href})`
    commit(updateText(b.id, `${b.text.slice(0, from)}${inserted}${b.text.slice(to)}`), { id: b.id, offset: from + inserted.length })
  }
  const applyFormat = (cmd: 'bold' | 'italic' | 'strike' | 'code' | 'link', target?: { block: string; from: number; to: number; quote: string }) => {
    const active = target ?? selBar
    if (!active) return
    const b = v.current.find(x => x.id === active.block); if (!b) return
    setSelBar(null)
    if (cmd === 'link') {
      setLinkPop({ block: b.id, from: active.from, to: active.to, x: selBar?.x ?? 160, y: (selBar?.y ?? 80) + 40, url: '' })
      return
    }
    const mark = cmd === 'bold' ? '**' : cmd === 'italic' ? '*' : cmd === 'strike' ? '~~' : '`'
    const next = toggleMark(b.text, active.from, active.to, mark)
    commit(updateText(b.id, next.text), { id: b.id, offset: next.end })
  }

  const focusOrAppendTail = useCallback(() => {
    if (readOnly) return
    const list = v.current
    const last = list[list.length - 1]
    if (last && last.type === 'p' && last.text === '') {
      setFocusId(last.id)
      if (root.current) place(last.id, 0, root.current)
      return
    }
    const nb: Block = { id: newBlockId(), type: 'p', text: '' }
    commit([...list, nb], { id: nb.id, offset: 0 })
  }, [readOnly, commit])

  const slashBoot = useRef(!!initialSlashOpen)
  useEffect(() => {
    if (!slashBoot.current || readOnly) return; slashBoot.current = false
    const nb: Block = { id: newBlockId(), type: 'p', text: '/' }; commit([...value, nb], { id: nb.id, offset: 1, slash: true })
  }, [])

  useLayoutEffect(() => {
    const r = req.current
    if (!r || !root.current) return
    req.current = null
    place(r.id, r.offset, root.current)
    if (r.slash) syncSlash()
    if (r.picker !== undefined) {
      const pt = caretRect(r.id)
      const start = r.pickerStart ?? Math.max(0, r.offset - 1)
      setMentionPop({
        id: r.id,
        start,
        end: r.offset,
        x: pt.x,
        y: pt.y,
        q: '',
        i: 0,
        filterKind: r.picker === 'all' ? undefined : r.picker,
        injectedAt: r.injectedAt,
      })
    }
  })

  const deleteAdjacentChip = useCallback((block: Block, offset: number, back: boolean): boolean => {
    if (block.type === 'code') return false
    const segs = parseInlineSegments(block.text)
    const hit = segs.find(seg => seg.token !== null && (back ? seg.end === offset : seg.start === offset))
    if (!hit) return false
    const nextText = block.text.slice(0, hit.start) + block.text.slice(hit.end)
    commit(updateText(block.id, nextText), { id: block.id, offset: hit.start })
    return true
  }, [commit])

  useEffect(() => {
    const el = root.current; if (!el || readOnly) return
    const replace = (text: string) => {
      const s = selection()!
      const list = v.current
      const i = list.findIndex(b => b.id === s.a.id), j = list.findIndex(b => b.id === s.b.id)
      const from = list[i]!, to = list[j]!
      const pre = from.text.slice(0, s.a.offset), post = to.text.slice(s.b.offset)
      const lines = text.split('\n')
      if (lines.length === 1) { const nb = { ...from, text: pre + text + post }; commit([...list.slice(0, i), nb, ...list.slice(j + 1)], { id: nb.id, offset: (pre + text).length }); return }
      const first = { ...from, text: pre + lines[0] }
      const mids = lines.slice(1, -1).map(l => ({ id: newBlockId(), type: 'p' as BlockType, text: l }))
      const last = { id: newBlockId(), type: from.type === 'todo' || from.type === 'bullet' || from.type === 'num' ? from.type : 'p' as BlockType, text: lines[lines.length - 1]! + post }
      commit([...list.slice(0, i), first, ...mids, last, ...list.slice(j + 1)], { id: last.id, offset: lines[lines.length - 1]!.length })
    }
    const split = () => {
      const s = selection()!; if (!s.collapsed) { replace('\n'); return }
      const list = v.current
      const i = list.findIndex(b => b.id === s.a.id)
      if (i < 0) return
      const b = list[i]!
      const before = b.text.slice(0, s.a.offset), after = b.text.slice(s.a.offset)
      if (!b.text && LIST_KINDS.includes(b.type) && b.indent) { commit(list.map(x => (x.id === b.id ? { ...x, indent: b.indent === 1 ? undefined : b.indent! - 1 } : x)), { id: b.id, offset: 0 }); return }
      if (!b.text && (b.type === 'bullet' || b.type === 'num' || b.type === 'todo' || b.type === 'quote')) { commit(list.map(x => (x.id === b.id ? { ...x, type: 'p', checked: undefined } : x)), { id: b.id, offset: 0 }); return }
      if (b.type === 'code' && before === '```') return
      const nt: BlockType = b.type === 'bullet' || b.type === 'num' || b.type === 'todo' ? b.type : 'p'
      const nb: Block = { id: newBlockId(), type: nt, text: after, checked: nt === 'todo' ? false : undefined, ...(LIST_KINDS.includes(nt) && b.indent ? { indent: b.indent } : {}) }
      commit([...list.slice(0, i), { ...b, text: before }, nb, ...list.slice(i + 1)], { id: nb.id, offset: 0 })
    }
    const onCompStart = (e: Event) => {
      if (inSpecial(e.target, root.current)) return
      composingRef.current = true
      composingTargetRef.current = e.target instanceof HTMLElement ? e.target : null
    }
    const syncActiveBlockText = (target?: EventTarget | null) => {
      const s = selection()
      const targetRow = target instanceof Node ? rowOf(target) : null
      const activeId = (targetRow && root.current?.contains(targetRow) ? targetRow.dataset.id : undefined) ?? s?.a.id
      if (!activeId) return
      const row = root.current?.querySelector<HTMLElement>(ownRow(activeId))
      const te = row && textOf(row)
      if (!te) return
      const text = readBlockMarkdown(te)
      const cur = v.current.find(b => b.id === activeId)
      if (cur && cur.text !== text) { v.current = updateText(cur.id, text); onChange(v.current) }
      syncSlash()
    }
    const finishComposing = (target?: EventTarget | null) => {
      const chosen = target ?? composingTargetRef.current
      composingRef.current = false
      composingTargetRef.current = null
      syncActiveBlockText(chosen)
    }
    const onCompEnd = (e: Event) => {
      if (inSpecial(e.target, root.current)) return
      finishComposing(e.target)
    }
    const onFocusOut = (e: FocusEvent) => {
      if (inSpecial(e.target, root.current) || !composingRef.current) return
      finishComposing(e.target)
    }
    if (flushRef) {
      flushRef.current = () => {
        if (composingRef.current) finishComposing()
        else syncActiveBlockText(composingTargetRef.current ?? (typeof document === 'undefined' ? null : document.activeElement))
      }
    }
    const onBefore = (e: InputEvent) => {
      if (inSpecial(e.target, root.current) || composingRef.current || e.isComposing) return
      const s = selection()
      if (!s) return
      const list = v.current
      const i = list.findIndex(b => b.id === s.a.id)
      if (i < 0) return
      const b = list[i]!
      switch (e.inputType) {
        case 'insertParagraph': case 'insertLineBreak': if (b.type === 'code' && s.collapsed && b.text.slice(0, s.a.offset) !== '```') return
          e.preventDefault()
          {
            const pre = b.text.slice(0, s.a.offset)
            const after = b.text.slice(s.a.offset)
            if (b.text === '---' && b.type === 'p') {
              const nb: Block = { id: newBlockId(), type: 'p', text: '' }
              commit([...list.slice(0, i), { id: b.id, type: 'divider', text: '' }, nb, ...list.slice(i + 1)], { id: nb.id, offset: 0 })
              return
            }
            const fence = b.type !== 'code' && s.collapsed ? CODE_FENCE_RE.exec(pre) : null
            if (fence) {
              const lang = fence[1] || undefined
              commit(list.map(x => (x.id === b.id ? { ...x, type: 'code', text: after, ...(lang ? { lang } : {}) } : x)), { id: b.id, offset: 0 })
              return
            }
          }
          split()
          return
        case 'insertFromPaste': case 'insertFromDrop': case 'insertReplacementText': {
          e.preventDefault()
          const files = [...(e.dataTransfer?.files ?? [])]
          if (files.length > 0 && hooks.current.onFiles && !(e.dataTransfer && carriesText(e.dataTransfer))) { hooks.current.onFiles(files, b.id); return }
          const structured = b.type !== 'code' && e.dataTransfer ? hooks.current.onPasteBlocks?.(e.dataTransfer) : null
          const only = structured?.length === 1 ? structured[0] : undefined
          // One converted paragraph (bold, a link) goes in where the caret is.
          if (only?.type === 'p') { replace(only.text); return }
          if (structured && structured.length > 0) {
            const j = list.findIndex(x => x.id === s.b.id)
            const pre = b.text.slice(0, s.a.offset), post = list[j]!.text.slice(s.b.offset)
            const tail = structured[structured.length - 1]!
            commit([
              ...list.slice(0, i),
              ...(pre === '' ? [] : [{ ...b, text: pre }]),
              ...structured,
              ...(post === '' ? [] : [{ id: newBlockId(), type: 'p' as BlockType, text: post }]),
              ...list.slice(j + 1),
            ], PROSE_KINDS.includes(tail.type) ? { id: tail.id, offset: tail.text.length } : undefined)
            return
          }
          const pasted = (e.dataTransfer?.getData('text/plain') ?? e.data ?? '').replace(/\r\n?/g, '\n')
          const trimmedPaste = pasted.trim()
          const startOffset = s.a.offset
          replace(pasted)
          if (e.inputType === 'insertFromPaste' && b.type !== 'code' && STANDALONE_HTTP_URL_RE.test(trimmedPaste)) {
            const pt = caretRect(b.id)
            setPasteUrlPop({ id: b.id, url: trimmedPaste, start: startOffset, end: startOffset + pasted.length, x: pt.x, y: pt.y })
          }
          return
        }
        case 'deleteByCut': e.preventDefault(); replace(''); return
        case 'insertText':
          if (!s.collapsed) { e.preventDefault(); replace(e.data ?? ''); return }
          if (e.data === ' ' && b.type !== 'code') {
            const pre = b.text.slice(0, s.a.offset)
            const after = b.text.slice(s.a.offset)
            if (pre === '---' && after === '' && b.type === 'p') {
              e.preventDefault()
              const nb: Block = { id: newBlockId(), type: 'p', text: '' }
              commit([...list.slice(0, i), { id: b.id, type: 'divider', text: '' }, nb, ...list.slice(i + 1)], { id: nb.id, offset: 0 })
              return
            }
            const fence = CODE_FENCE_RE.exec(pre)
            if (fence) {
              e.preventDefault()
              const lang = fence[1] || undefined
              commit(list.map(x => (x.id === b.id ? { ...x, type: 'code', text: after, ...(lang ? { lang } : {}) } : x)), { id: b.id, offset: 0 })
              return
            }
            const md = MD[pre]
            if (md) {
              e.preventDefault()
              commit(list.map(x => (x.id === b.id ? { ...x, type: md.type, text: after, checked: md.type === 'todo' ? (md.checked ?? false) : undefined } : x)), { id: b.id, offset: 0 })
              return
            }
          }
          return
        case 'deleteContentBackward': case 'deleteWordBackward': case 'deleteContentForward': case 'deleteWordForward': {
          if (!s.collapsed) { e.preventDefault(); replace(''); return }
          const back = e.inputType.includes('Backward')
          if (deleteAdjacentChip(b, s.a.offset, back)) { e.preventDefault(); return }
          if (back && s.a.offset === 0) {
            e.preventDefault()
            if (b.type !== 'p') { commit(list.map(x => (x.id === b.id ? { ...x, type: 'p', checked: undefined, indent: undefined } : x)), { id: b.id, offset: 0 }); return }
            if (i === 0) return
            const p = list[i - 1]!
            if (!PROSE_KINDS.includes(p.type)) {
              if (p.type === 'divider') commit([...list.slice(0, i - 1), ...list.slice(i)], { id: b.id, offset: 0 })
              return
            }
            commit([...list.slice(0, i - 1), { ...p, text: p.text + b.text }, ...list.slice(i + 1)], { id: p.id, offset: p.text.length })
            return
          }
          if (!back && s.a.offset === b.text.length && i < list.length - 1) {
            e.preventDefault()
            const n = list[i + 1]!
            if (!PROSE_KINDS.includes(n.type)) {
              if (n.type === 'divider') commit([...list.slice(0, i + 1), ...list.slice(i + 2)], { id: b.id, offset: b.text.length })
              return
            }
            commit([...list.slice(0, i), { ...b, text: b.text + n.text }, ...list.slice(i + 2)], { id: b.id, offset: b.text.length })
            return
          }
        }
      }
    }
    const onInput = (e: Event) => {
      if (inSpecial(e.target, root.current) || composingRef.current || (e as InputEvent).isComposing) return
      syncActiveBlockText(e.target)
    }
    const onSel = () => {
      const s = selection()
      const inEditor = !!(s && el.contains(getSelection()!.anchorNode) && !inSpecial(getSelection()!.anchorNode, el))
      setFocusId(inEditor ? s.a.id : null)
      const pops = popRef.current
      if (pops.slash && (!inEditor || !s.collapsed || s.a.id !== pops.slash.id || s.a.offset <= pops.slash.start)) setSlash(null)
      if (pops.wikiPop && (!inEditor || !s.collapsed || s.a.id !== pops.wikiPop.id || s.a.offset < pops.wikiPop.start + 2)) setWikiPop(null)
      if (pops.mentionPop && (!inEditor || !s.collapsed || s.a.id !== pops.mentionPop.id || s.a.offset <= pops.mentionPop.start)) setMentionPop(null)
      if (pops.emojiPop && (!inEditor || !s.collapsed || s.a.id !== pops.emojiPop.id || s.a.offset <= pops.emojiPop.start)) setEmojiPop(null)
    }
    // A pasted screenshot or copied file raises no editable input, so it is read from the paste itself.
    const onPasteFiles = (e: ClipboardEvent) => {
      if (inSpecial(e.target, root.current) || !hooks.current.onFiles) return
      const files = [...(e.clipboardData?.files ?? [])]
      if (files.length === 0 || e.clipboardData && carriesText(e.clipboardData)) return
      e.preventDefault()
      hooks.current.onFiles(files, selection()?.a.id ?? null)
    }
    el.addEventListener('paste', onPasteFiles)
    el.addEventListener('compositionstart', onCompStart)
    el.addEventListener('compositionend', onCompEnd)
    el.addEventListener('focusout', onFocusOut)
    el.addEventListener('beforeinput', onBefore)
    el.addEventListener('input', onInput)
    document.addEventListener('selectionchange', onSel)
    return () => {
      if (flushRef) flushRef.current = null
      el.removeEventListener('paste', onPasteFiles)
      el.removeEventListener('compositionstart', onCompStart)
      el.removeEventListener('compositionend', onCompEnd)
      el.removeEventListener('focusout', onFocusOut)
      el.removeEventListener('beforeinput', onBefore)
      el.removeEventListener('input', onInput)
      document.removeEventListener('selectionchange', onSel)
    }
  }, [readOnly, commit, onChange, syncSlash, deleteAdjacentChip, flushRef])

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (inSpecial(e.target, root.current) || composingRef.current || isComposingKey(e)) return
    if (slash) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setSlash(null); return }
      if (items.length) {
        if (e.key === 'ArrowDown') { e.preventDefault(); lockHoverForKeyboard(); setSlash({ ...slash, i: (slashIdx + 1) % items.length }) }
        else if (e.key === 'ArrowUp') { e.preventDefault(); lockHoverForKeyboard(); setSlash({ ...slash, i: (slashIdx - 1 + items.length) % items.length }) }
        else if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); choose(items[slashIdx]!) }
        return
      }
    }
    if (wikiPop) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setWikiPop(null); return }
      if (wikiMatches.length) {
        if (e.key === 'ArrowDown') { e.preventDefault(); lockHoverForKeyboard(); setWikiPop({ ...wikiPop, i: (wikiIdx + 1) % wikiMatches.length }) }
        else if (e.key === 'ArrowUp') { e.preventDefault(); lockHoverForKeyboard(); setWikiPop({ ...wikiPop, i: (wikiIdx - 1 + wikiMatches.length) % wikiMatches.length }) }
        else if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); chooseWiki(wikiMatches[wikiIdx]!) }
        return
      }
    }
    if (mentionPop) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); dismissMentionPop(); return }
      if (mentionCount > 0) {
        if (e.key === 'ArrowDown') { e.preventDefault(); lockHoverForKeyboard(); setMentionPop({ ...mentionPop, i: (mentionIdx + 1) % mentionCount }) }
        else if (e.key === 'ArrowUp') { e.preventDefault(); lockHoverForKeyboard(); setMentionPop({ ...mentionPop, i: (mentionIdx - 1 + mentionCount) % mentionCount }) }
        else if (e.key === 'Enter' || e.key === 'Tab') {
          e.preventDefault()
          if (hasObjects) chooseObject(flatObjectMatches[mentionIdx]!)
          else chooseMention(mentionMatches[mentionIdx]!)
        }
        return
      }
    }
    if (emojiPop) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setEmojiPop(null); return }
      if (emojiMatches.length > 0) {
        if (e.key === 'ArrowDown') { e.preventDefault(); lockHoverForKeyboard(); setEmojiPop({ ...emojiPop, i: (emojiIdx + 1) % emojiMatches.length }) }
        else if (e.key === 'ArrowUp') { e.preventDefault(); lockHoverForKeyboard(); setEmojiPop({ ...emojiPop, i: (emojiIdx - 1 + emojiMatches.length) % emojiMatches.length }) }
        else if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); chooseEmoji(emojiMatches[emojiIdx]!) }
        return
      }
    }
    if (pasteUrlPop) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setPasteUrlPop(null); return }
      if (e.key === 'ArrowDown') { e.preventDefault(); setPasteUrlPop({ ...pasteUrlPop, i: (pasteIdx + 1) % pasteModes.length }); return }
      if (e.key === 'ArrowUp') { e.preventDefault(); setPasteUrlPop({ ...pasteUrlPop, i: (pasteIdx - 1 + pasteModes.length) % pasteModes.length }); return }
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); choosePasteUrlMode(pasteModes[pasteIdx]!); return }
      // Typing on means the address stays as it is.
      if (e.key !== 'Shift' && e.key !== 'Control' && e.key !== 'Meta' && e.key !== 'Alt') setPasteUrlPop(null)
    }
    if (e.key === 'Tab' && !readOnly && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const s = selection()
      if (s && s.collapsed) {
        const cur = v.current.find(x => x.id === s.a.id)
        if (cur && (cur.type === 'bullet' || cur.type === 'num' || cur.type === 'todo')) {
          e.preventDefault()
          const curIndent = cur.indent ?? 0
          // A list item can sit one level under the item above it, never deeper.
          const above = v.current[v.current.findIndex(x => x.id === cur.id) - 1]
          const deepest = above && LIST_KINDS.includes(above.type) ? Math.min(6, (above.indent ?? 0) + 1) : 0
          const nextIndent = e.shiftKey ? Math.max(0, curIndent - 1) : Math.max(curIndent, Math.min(deepest, curIndent + 1))
          if (nextIndent !== curIndent) {
            commit(
              v.current.map(x => (x.id === cur.id ? { ...x, indent: nextIndent === 0 ? undefined : nextIndent } : x)),
              { id: cur.id, offset: s.a.offset },
            )
          }
          return
        }
      }
    }
    if ((e.key === 'Backspace' || e.key === 'Delete') && !readOnly) {
      const s = selection()
      if (s && s.collapsed) {
        const cur = v.current.find(x => x.id === s.a.id)
        if (cur && deleteAdjacentChip(cur, s.a.offset, e.key === 'Backspace')) {
          e.preventDefault()
          return
        }
      }
    }
    const findNextProseBlock = (idx: number, dir: -1 | 1): Block | undefined => {
      let nextIdx = idx + dir
      while (nextIdx >= 0 && nextIdx < v.current.length && !PROSE_KINDS.includes(v.current[nextIdx]!.type)) nextIdx += dir
      return nextIdx >= 0 && nextIdx < v.current.length ? v.current[nextIdx] : undefined
    }
    if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const s = selection()
      if (s && s.collapsed) {
        const idx = v.current.findIndex(b => b.id === s.a.id)
        const cur = idx >= 0 ? v.current[idx] : undefined
        if (cur) {
          const dir = e.key === 'ArrowLeft' ? -1 : 1
          if ((dir === -1 && s.a.offset === 0) || (dir === 1 && s.a.offset === cur.text.length)) {
            const target = findNextProseBlock(idx, dir)
            if (target) {
              e.preventDefault()
              const nextOffset = dir === -1 ? target.text.length : 0
              setFocusId(target.id)
              if (root.current) place(target.id, nextOffset, root.current)
              return
            }
          }
        }
      }
    }
    if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const s = selection()
      if (s && s.collapsed) {
        const idx = v.current.findIndex(b => b.id === s.a.id)
        const cur = idx >= 0 ? v.current[idx] : undefined
        const te = root.current?.querySelector<HTMLElement>(ownText(s.a.id))
        if (cur && te) {
          const dir = e.key === 'ArrowUp' ? -1 : 1
          const isEdge = (() => {
            const sel = getSelection()
            if (sel && sel.rangeCount > 0) {
              const cr = sel.getRangeAt(0).getBoundingClientRect?.()
              const tr = te.getBoundingClientRect?.()
              if (cr && tr && tr.height > 0 && (cr.height > 0 || cr.top > 0)) {
                const lineH = parseFloat(getComputedStyle(te).lineHeight) || 20
                return dir === -1 ? cr.top - tr.top < lineH * 0.8 : tr.bottom - cr.bottom < lineH * 0.8
              }
            }
            return dir === -1 ? !cur.text.slice(0, s.a.offset).includes('\n') : !cur.text.slice(s.a.offset).includes('\n')
          })()
          if (isEdge) {
            const target = findNextProseBlock(idx, dir)
            if (target) {
              e.preventDefault()
              const nextOffset = Math.min(s.a.offset, target.text.length)
              req.current = { id: target.id, offset: nextOffset }
              setFocusId(target.id)
              return
            }
          }
        }
      }
    }
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && !readOnly && selBar) {
      const key = e.key.toLowerCase()
      if (key === 'b') { e.preventDefault(); applyFormat('bold') }
      else if (key === 'i') { e.preventDefault(); applyFormat('italic') }
      else if (key === 'e') { e.preventDefault(); applyFormat('code') }
      else if (key === 'k') { e.preventDefault(); applyFormat('link') }
    }
  }
  const plainType = (type: string) => type.replace(/^rich_/, '')
  const isTextBlock = (type: string) => PROSE_KINDS.includes(plainType(type)) || TOGGLE_HEADING_RE.test(type)
  const textTargets = ALL.filter(s => s.pickerKind === undefined && isTextBlock(s.type))
  const turn = (b: Block, type: BlockType) => {
    let text = b.text
    let body = ''
    if (TOGGLE_HEADING_RE.test(b.type)) {
      try {
        const held = JSON.parse(b.text) as { title?: string; body?: string }
        text = held.title ?? ''
        body = held.body ?? ''
      } catch (error) { void error }
    }
    if (TOGGLE_HEADING_RE.test(type)) text = JSON.stringify({ title: text, body, open: true })
    commit(v.current.map(x => (x.id === b.id ? { ...x, type, text, checked: type === 'todo' ? false : undefined, ...(LIST_KINDS.includes(type) ? {} : { indent: undefined }) } : x)))
  }
  /** One commit adds the block and opens the block picker in it, so one undo removes it. */
  const insertBelow = (i: number) => {
    const nb: Block = { id: newBlockId(), type: 'p', text: '/' }
    commit([...v.current.slice(0, i + 1), nb, ...v.current.slice(i + 1)], { id: nb.id, offset: 1, slash: true })
  }
  /** The blocks an action on `id` applies to: the picked blocks when it is one of them. */
  const together = (id: string): readonly string[] => (picked.includes(id) ? v.current.filter(x => picked.includes(x.id)).map(x => x.id) : [id])
  const duplicate = (id: string) => {
    const ids = together(id)
    const list = v.current
    const last = list.findIndex(x => x.id === ids[ids.length - 1])
    commit([...list.slice(0, last + 1), ...list.filter(x => ids.includes(x.id)).map(x => ({ ...x, id: newBlockId() })), ...list.slice(last + 1)])
  }
  const remove = (id: string) => {
    const ids = together(id)
    const rest = v.current.filter(x => !ids.includes(x.id))
    setPicked([])
    commit(rest.length > 0 ? rest : [{ id, type: 'p', text: '' }])
  }
  const menuFor = (b: Block, i: number): MenuEntry[] => [
    { id: 'add', label: t('insertBelow'), icon: Plus, onSelect: () => { insertBelow(i) } },
    ...(beside && i > 0 ? [{ id: 'beside', label: beside.label, onSelect: () => { putBeside(b.id, v.current[i - 1]!.id, 'right') } }] : []),
    ...(isTextBlock(b.type) ? [{ type: 'submenu' as const, id: 'turn', label: t('turnInto'), icon: Type, items: textTargets.map(s => ({ id: s.type, label: slashLabel(s), icon: s.icon, checked: plainType(b.type) === s.type, role: 'menuitemradio' as const, onSelect: () => { turn(b, s.type) } })) }] : []),
    { id: 'dup', label: t('duplicate'), onSelect: () => { duplicate(b.id) } },
    { type: 'sep' }, { id: 'del', label: t('delete'), danger: true, onSelect: () => { remove(b.id) } },
  ]
  const pickTo = (id: string) => {
    const list = v.current
    const anchor = pickAnchor.current !== null && list.some(x => x.id === pickAnchor.current) ? pickAnchor.current : focusId ?? id
    pickAnchor.current = anchor
    const from = list.findIndex(x => x.id === anchor), to = list.findIndex(x => x.id === id)
    setPicked(list.slice(Math.min(from < 0 ? to : from, to), Math.max(from, to) + 1).map(x => x.id))
  }
  const move = (id: string, over: string, after: boolean) => {
    const ids = together(id)
    if (ids.includes(over)) return
    const list = v.current
    const moved = list.filter(b => ids.includes(b.id))
    const rest = list.filter(b => !ids.includes(b.id))
    const at = rest.findIndex(b => b.id === over)
    if (at < 0) return
    const k = at + (after ? 1 : 0)
    commit([...rest.slice(0, k), ...moved, ...rest.slice(k)])
  }
  const putBeside = (id: string, over: string, side: 'left' | 'right'): boolean => {
    const ids = together(id)
    const list = v.current
    const target = list.find(b => b.id === over)
    if (ids.includes(over) || !target || !beside) return false
    const made = beside.make(list.filter(b => ids.includes(b.id)), target, side)
    if (!made) return false
    setPicked([])
    commit(list.filter(b => !ids.includes(b.id)).map(b => (b.id === over ? made : b)))
    return true
  }
  /** Blocks dragged here from an editor nested in this one, inserted before or after the block `over`. */
  const takeOver = (data: string, over: string | undefined, after: boolean) => {
    let moved: Block[]
    try { moved = (JSON.parse(data) as Block[]).map(b => ({ ...b, id: newBlockId() })) }
    catch (_notBlocks) { return }
    draggedBlocksTaken = true
    const list = v.current
    const at = list.findIndex(b => b.id === over)
    const k = at < 0 ? list.length : at + (after ? 1 : 0)
    commit([...list.slice(0, k), ...moved, ...list.slice(k)])
  }
  const endDrag = () => {
    if (drag && draggedBlocksTaken && onDraggedOut) {
      const ids = together(drag)
      onDraggedOut(v.current.filter(b => !ids.includes(b.id)))
    }
    setDrag(null); setDrop(null)
  }
  /** This editor's row around a node, past the rows of editors nested in it. */
  const outerRow = (node: Node) => {
    let row = rowOf(node)
    while (row && row.parentElement !== root.current) row = rowOf(row.parentElement)
    return row
  }

  const runs: number[] = []
  const numbers = value.map((b) => {
    const depth = LIST_KINDS.includes(b.type) ? b.indent ?? 0 : -1
    // Deeper counts end with their parent; a bullet or other block ends the count at its own depth.
    runs.length = Math.min(runs.length, depth + 1)
    runs[depth] = b.type === 'num' ? (runs[depth] ?? 0) + 1 : 0
    return runs[depth] ?? 0
  })

  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [openToggles, setOpenToggles] = useState<Readonly<Record<string, boolean>>>({})
  const CODE_LANGS = ['', 'ts', 'tsx', 'js', 'py', 'sh', 'json', 'sql', 'css', 'html', 'md', 'yaml', 'go', 'rust'] as const
  const CALLOUT_TONES = ['note', 'tip', 'warning', 'danger'] as const

  const portalRoot = typeof document === 'undefined' ? null : document.body
  let flatIdx = 0
  return (
    <div className={css.be} ref={root} role="textbox" aria-multiline aria-label={t('document')} onKeyDownCapture={onKeyDown}
      onMouseDown={(e) => {
        const chip = (e.target as HTMLElement | null)?.closest?.<HTMLElement>('[data-inline-raw]')
        if (chip && chip.tagName !== 'A') e.preventDefault()
      }}
      onClick={(e) => {
        const chip = (e.target as HTMLElement | null)?.closest?.<HTMLElement>('[data-inline-raw]')
        if (chip) {
          const kind = (chip.dataset.inlineKind ?? 'link') as InlineRefKind
          const raw = chip.dataset.inlineRaw ?? ''
          const target = chip.dataset.inlineTarget ?? ''
          const label = chip.dataset.inlineLabel ?? chip.textContent ?? target
          const entityKind = chip.dataset.entityKind
          const entityId = chip.dataset.entityId
          const spaceId = chip.dataset.entitySpaceId
          const anchor = chip.dataset.entityAnchor
          if (kind !== 'link') {
            e.preventDefault()
            e.stopPropagation()
            if (onClickRef !== undefined) {
              onClickRef({ kind, raw, label, target, ...(entityKind === undefined ? {} : { entityKind }), ...(entityId === undefined ? {} : { entityId }), ...(spaceId === undefined ? {} : { spaceId }), ...(anchor === undefined ? {} : { anchor }) })
            } else if (entityKind !== undefined && entityId !== undefined && entitySurface?.open !== undefined) {
              entitySurface.open({ kind: entityKind, id: entityId, spaceId, anchor, label }, e.metaKey || e.ctrlKey ? 'main' : 'peek')
            }
          }
          return
        }
        if (onMarkClick && markRef.current?.length) {
          const r = document.caretRangeFromPoint?.(e.clientX, e.clientY)
          const at = r && pos(r.startContainer, r.startOffset)
          const hit = at && markRef.current.find(m => !m.detached && m.block === at.id && at.offset >= m.from && at.offset <= m.to)
          if (hit) { onMarkClick(hit.id); return }
        }
        if (e.target === root.current) focusOrAppendTail()
      }}
      onDragOver={(e) => {
        const types = [...(e.dataTransfer?.types ?? [])]
        const foreign = !drag && !!beside && types.includes(BLOCKS_MIME)
        if (!drag && !foreign) { if (!readOnly && onFiles && types.includes('Files')) e.preventDefault(); return }
        e.preventDefault()
        // The editor the block came from answers for itself; the page around it stays out of that drag.
        if (drag) e.stopPropagation()
        const row = outerRow(e.target as Node)
        if (!row) return
        const r = row.getBoundingClientRect()
        const inside = e.clientX >= r.left && e.clientX <= r.right
        // A narrow page keeps the handle inside its right edge and has no room for columns by dragging.
        const side = beside && drag && inside && r.width > 480 && !together(drag).includes(row.dataset.id!)
          ? e.clientX < r.left + 32 ? 'left' as const : e.clientX > r.right - 64 ? 'right' as const : undefined
          : undefined
        setDrop({ id: row.dataset.id!, after: e.clientY > r.top + r.height / 2, side })
      }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrop(null) }}
      onDrop={(e) => {
        // A nested editor hands files to the page, which is the only place that can store them.
        const files = [...(e.dataTransfer?.files ?? [])]
        if (!drag && files.length > 0) {
          if (!onFiles) return
          e.preventDefault()
          e.stopPropagation()
          if (!readOnly) onFiles(files, outerRow(e.target as Node)?.dataset.id ?? null)
          return
        }
        const data = !drag && beside ? e.dataTransfer?.getData(BLOCKS_MIME) : ''
        if (!drag && !data) return
        e.preventDefault()
        e.stopPropagation()
        if (data) takeOver(data, drop?.id, drop?.after ?? true)
        else if (drag && drop && !(drop.side && putBeside(drag, drop.id, drop.side))) move(drag, drop.id, drop.after)
        setDrag(null); setDrop(null)
      }}>
      {value.map((b, i) => (
        <div key={b.id} data-be-row="" className={css.beRow} data-agent={!!b.agent || undefined} data-id={b.id} data-type={b.type} data-indent={b.indent || undefined} data-tone={b.type === 'callout' ? (b.tone ?? 'note') : undefined} data-focus={focusId === b.id || undefined} data-picked={picked.includes(b.id) || undefined} data-empty={b.text === '' || undefined} data-drop={drop?.id === b.id ? drop.side ?? (drop.after ? 'after' : 'before') : undefined} style={b.indent ? { paddingLeft: b.indent * 24 } : undefined}>
          {!readOnly && <div className={css.beGutter} data-be-gutter="" contentEditable={false}>
            <button type="button" className={css.beG} tabIndex={-1} aria-label={t('insertBelow')} onMouseDown={(e) => { e.preventDefault() }} onClick={() => { insertBelow(i) }}><Plus size={14} /></button>
            <Menu label={t('blockMenu')} trigger={p => <button type="button" {...p} onClickCapture={(e) => { if (!e.shiftKey) return; e.preventDefault(); e.stopPropagation(); pickTo(b.id) }} className={cx(css.beG, css.beGrip)} tabIndex={-1} draggable aria-label={t('dragOrOpenBlockMenu')} onDragStart={(e) => { setDrag(b.id); draggedBlocksTaken = false; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', b.id); const ids = together(b.id); e.dataTransfer.setData(BLOCKS_MIME, JSON.stringify(v.current.filter(x => ids.includes(x.id)))) }} onDragEnd={endDrag}><GripVertical size={14} /></button>} items={menuFor(b, i)} />
          </div>}
          {PROSE_KINDS.includes(b.type) ? <>
            {b.type === 'bullet' && <span className={css.beMark} contentEditable={false}>•</span>}
            {b.type === 'num' && <span className={cx(css.beMark, css.tnum)} contentEditable={false}>{numbers[i]}.</span>}
            {b.type === 'toggle' && <button type="button" className={css.beMark} contentEditable={false} tabIndex={-1} aria-label={t('toggle')} aria-expanded={!!openToggles[b.id]} style={{ border: 0, background: 'transparent', cursor: 'pointer', transform: openToggles[b.id] ? 'rotate(90deg)' : undefined, transition: 'transform 120ms ease' }} onMouseDown={(e) => { e.preventDefault() }} onClick={() => { setOpenToggles(prev => ({ ...prev, [b.id]: !prev[b.id] })) }}><ChevronRight size={14} /></button>}
            {b.type === 'callout' && <button type="button" className={cx(css.beMark, css.beCalloutIc)} contentEditable={false} tabIndex={-1} aria-label={t('kCallout')} style={{ border: 0, background: 'transparent', cursor: readOnly ? 'default' : 'pointer' }} onMouseDown={(e) => { e.preventDefault() }} onClick={() => { if (readOnly) return; const curIdx = CALLOUT_TONES.indexOf((b.tone ?? 'note') as (typeof CALLOUT_TONES)[number]); const nextTone = CALLOUT_TONES[(curIdx + 1) % CALLOUT_TONES.length]; commit(v.current.map(x => (x.id === b.id ? { ...x, tone: nextTone } : x))) }}><Info size={16} /></button>}
            {b.type === 'todo' && <button type="button" className={cx(css.beMark, css.beCheck)} contentEditable={false} tabIndex={-1} role="checkbox" aria-checked={!!b.checked} aria-readonly={readOnly || undefined} aria-label={b.text.trim() || t('toDo')} onMouseDown={(e) => { e.preventDefault() }} onClick={() => { if (readOnly) return; commit(v.current.map(x => (x.id === b.id ? { ...x, checked: !x.checked } : x))) }}><span className={css.check} data-on={!!b.checked}>{b.checked && <Check size={12} strokeWidth={2.5} />}</span></button>}
            <BlockText id={b.id} text={b.text} ph={phOf(b)} done={b.type === 'todo' && b.checked} readOnly={readOnly} isCode={b.type === 'code'} theme={theme} renderInlineChip={renderInlineChip} />
            {b.type === 'code' && (
              <div data-be-special="" contentEditable={false} style={{ position: 'absolute', top: 6, right: 8, display: 'inline-flex', alignItems: 'center', gap: 4, zIndex: 2 }}>
                {!readOnly && (
                  <select
                    aria-label={t('kCodeBlock')}
                    value={b.lang ?? ''}
                    onChange={(e) => { const lang = e.target.value || undefined; commit(v.current.map(x => (x.id === b.id ? { ...x, lang } : x))) }}
                    style={{ height: 'var(--dsw-control-h-xs)', padding: '0 var(--dsw-space-1)', border: 'var(--dsw-border-width) solid var(--dsw-border-default)', borderRadius: 'var(--dsw-radius-8)', background: 'var(--dsw-bg-canvas)', color: 'var(--dsw-text-2)', fontSize: 'var(--dsw-font-size-12)' }}
                  >
                    {CODE_LANGS.map(l => <option key={l || 'plain'} value={l}>{l || t('kText')}</option>)}
                  </select>
                )}
                <button
                  type="button"
                  aria-label={t('copyLink')}
                  onClick={() => {
                    void navigator.clipboard?.writeText?.(b.text)
                    setCopiedId(b.id)
                    setTimeout(() => { setCopiedId(cur => (cur === b.id ? null : cur)) }, 1500)
                  }}
                  className={css.ibtn} data-size="xs"
                >
                  {copiedId === b.id ? <Check size={12} /> : <Copy size={12} />}
                </button>
              </div>
            )}
          </> : <div className={css.beSpecial} data-be-special="" contentEditable={false}>{b.type === 'divider' ? <hr className={css.beHr} /> : special?.(b)}</div>}
        </div>
      ))}
      {!readOnly && (
        <div
          data-be-tail=""
          contentEditable={false}
          style={{ minHeight: 120, cursor: 'text' }}
          onMouseDown={(e) => { e.preventDefault(); focusOrAppendTail() }}
        />
      )}
      {portalRoot && slash && items.length > 0 && createPortal(
        <CaretList listRef={slashListRef} style={{ position: 'fixed', left: Math.max(8, Math.min(slash.x, innerWidth - 328)), top: slash.y + 360 > innerHeight ? Math.max(8, slash.y - 370) : slash.y, maxHeight: 360, overflowY: 'auto', zIndex: 1100, width: hasSlashSections ? 304 : 260 }}>
          {hasSlashSections ? (() => {
            let slashFlat = 0
            return slashGroups.map(group => (
              <div key={group.section}>
                <div className={css.menuLabel}>{slashSectionLabels?.[group.section] ?? (group.section === 'basic' ? t('basicBlocks') : group.section)}</div>
                {group.items.map((s) => {
                  const k = slashFlat++
                  return (
                    <button key={s.type} type="button" role="option" aria-selected={k === slashIdx} className={css.menuItem} data-active={k === slashIdx} style={s.description ? { height: 'auto', paddingTop: 5, paddingBottom: 5, alignItems: 'flex-start' } : undefined} onMouseDown={(e) => { e.preventDefault(); choose(s) }} onMouseMove={(e) => { if (acceptPointerHover(e) && slashIdx !== k) setSlash({ ...slash, i: k }) }}>
                      <span style={{ marginTop: s.description ? 2 : 0, display: 'inline-flex', flex: 'none' }}><I icon={s.icon} size={14} /></span>
                      <span className={css.grow} style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0, textAlign: 'left' }}>
                        <span className={css.trunc}>{slashLabel(s)}</span>
                        {s.description && <span style={{ fontSize: 'var(--dsw-font-size-12)', lineHeight: 'var(--dsw-leading-12)', color: 'var(--dsw-text-3)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.description}</span>}
                      </span>
                      {s.md && <span className={cx(css.sc, css.c3)}>{s.md}</span>}
                    </button>
                  )
                })}
              </div>
            ))
          })() : (
            <>
              <div className={css.menuLabel}>{t('basicBlocks')}</div>
              {items.map((s, k) => <button key={s.type} type="button" role="option" aria-selected={k === slashIdx} className={css.menuItem} data-active={k === slashIdx} onMouseDown={(e) => { e.preventDefault(); choose(s) }} onMouseMove={(e) => { if (acceptPointerHover(e) && slashIdx !== k) setSlash({ ...slash, i: k }) }}><I icon={s.icon} size={14} /><span className={css.grow}>{slashLabel(s)}</span><span className={cx(css.sc, css.c3)}>{s.md}</span></button>)}
            </>
          )}
        </CaretList>,
        portalRoot,
      )}
      {portalRoot && wikiPop && wikiMatches.length > 0 && createPortal(
        <CaretList listRef={wikiListRef} style={{ position: 'fixed', left: Math.max(8, Math.min(wikiPop.x, innerWidth - 316)), top: wikiPop.y + 240 > innerHeight ? Math.max(8, wikiPop.y - 260) : wikiPop.y, maxHeight: 240, overflowY: 'auto', zIndex: 1100, width: 300 }}>
          {wikiMatches.map((w, k) => <button key={w.id} type="button" role="option" aria-selected={k === wikiIdx} className={css.menuItem} data-active={k === wikiIdx} onMouseDown={(e) => { e.preventDefault(); chooseWiki(w) }} onMouseMove={(e) => { if (acceptPointerHover(e) && wikiIdx !== k) setWikiPop({ ...wikiPop, i: k }) }}><I icon={w.kind === 'db' ? Table2 : FileText} size={14} /><span className={css.grow}>{w.title}</span></button>)}
        </CaretList>,
        portalRoot,
      )}
      {portalRoot && mentionPop && hasObjects && createPortal(
        <MenuSurface
          data-popover-portal=""
          contentEditable={false}
          onMouseDown={(e) => { e.preventDefault() }}
          style={{ position: 'fixed', left: Math.max(8, Math.min(mentionPop.x, innerWidth - 328)), top: mentionPop.y + 300 > innerHeight ? Math.max(8, mentionPop.y - 310) : mentionPop.y, maxHeight: 300, overflowY: 'auto', zIndex: 1100, width: 312 }}
        >
          <div ref={mentionListRef} className={css.beSlash} role="listbox">
            {objectGroups.length === 0 ? (
              <div className={css.menuLabel}>{objectLabels?.empty ?? t('noMatches')}</div>
            ) : objectGroups.map((group) => {
              const heading = objectCategoryLabel(group.kind, objectLabels)
              return (
                <div key={group.kind}>
                  {heading && <div className={css.menuLabel}>{heading}</div>}
                  {group.items.map((item) => {
                    const k = flatIdx++
                    return (
                      <button key={`${item.kind}:${item.id}`} type="button" role="option" aria-selected={k === mentionIdx} className={css.menuItem} data-active={k === mentionIdx} onMouseDown={(e) => { e.preventDefault(); chooseObject(item) }} onMouseMove={(e) => { if (acceptPointerHover(e) && mentionIdx !== k) setMentionPop({ ...mentionPop, i: k }) }}>
                        {item.icon ?? <I icon={defaultObjectIcon(item.kind)} size={14} />}
                        <span className={css.grow}>{item.label}</span>
                        {item.subtitle && <span className={cx(css.sc, css.c3)}>{item.subtitle}</span>}
                      </button>
                    )
                  })}
                </div>
              )
            })}
          </div>
        </MenuSurface>,
        portalRoot,
      )}
      {portalRoot && mentionPop && !hasObjects && mentionMatches.length > 0 && createPortal(
        <CaretList listRef={mentionListRef} style={{ position: 'fixed', left: Math.max(8, Math.min(mentionPop.x, innerWidth - 280)), top: mentionPop.y + 240 > innerHeight ? Math.max(8, mentionPop.y - 260) : mentionPop.y, maxHeight: 240, overflowY: 'auto', zIndex: 1100, width: 268 }}>
          {mentionMatches.map((m, k) => <button key={m.id} type="button" role="option" aria-selected={k === mentionIdx} className={css.menuItem} data-active={k === mentionIdx} onMouseDown={(e) => { e.preventDefault(); chooseMention(m) }} onMouseMove={(e) => { if (acceptPointerHover(e) && mentionIdx !== k) setMentionPop({ ...mentionPop, i: k }) }}><I icon={User} size={14} /><span className={css.grow}>{m.name}</span></button>)}
        </CaretList>,
        portalRoot,
      )}
      {portalRoot && emojiPop && emojiMatches.length > 0 && createPortal(
        <MenuSurface
          data-popover-portal=""
          data-emoji-picker=""
          contentEditable={false}
          onMouseDown={(e) => { e.preventDefault() }}
          style={{ position: 'fixed', left: Math.max(8, Math.min(emojiPop.x, innerWidth - 280)), top: emojiPop.y + 260 > innerHeight ? Math.max(8, emojiPop.y - 270) : emojiPop.y, maxHeight: 260, overflowY: 'auto', zIndex: 1100, width: 268 }}
        >
          <div ref={emojiListRef} className={css.beSlash} role="listbox" aria-label={t('emojiPickerTitle')}>
            <div className={css.menuLabel}>{t('emojiPickerTitle')}</div>
            {emojiMatches.map((em, k) => (
              <button
                key={em.name}
                type="button"
                role="option"
                aria-selected={k === emojiIdx}
                className={css.menuItem}
                data-active={k === emojiIdx}
                onMouseDown={(e) => { e.preventDefault(); chooseEmoji(em) }}
                onMouseMove={(e) => { if (acceptPointerHover(e) && emojiIdx !== k) setEmojiPop({ ...emojiPop, i: k }) }}
              >
                <span style={{ fontSize: 'var(--dsw-font-size-16)', lineHeight: 1, flex: 'none' }}>{em.emoji}</span>
                <span className={css.grow}>:{em.name}:</span>
              </button>
            ))}
          </div>
        </MenuSurface>,
        portalRoot,
      )}
      {portalRoot && pasteUrlPop && !readOnly && createPortal(
        <MenuSurface
          data-popover-portal=""
          data-paste-url-menu=""
          contentEditable={false}
          onMouseDown={(e) => { e.preventDefault() }}
          style={{ position: 'fixed', left: Math.max(8, Math.min(pasteUrlPop.x, innerWidth - 268)), top: pasteUrlPop.y + 200 > innerHeight ? Math.max(8, pasteUrlPop.y - 210) : pasteUrlPop.y, zIndex: 1110, width: 248 }}
        >
          <div className={css.beSlash} role="menu" aria-label={t('pasteUrlAs')}>
            <div className={css.menuLabel}>{t('pasteUrlAs')}</div>
            {pasteModes.map((mode, k) => (
              <button
                key={mode}
                type="button"
                role="menuitem"
                className={css.menuItem}
                data-active={k === pasteIdx}
                onMouseDown={(e) => { e.preventDefault(); choosePasteUrlMode(mode) }}
              >
                <span className={css.grow}>{t(mode === 'url' ? 'pasteAsUrl' : mode === 'mention' ? 'pasteAsMention' : mode === 'preview' ? 'pasteAsPreview' : mode === 'bookmark' ? 'pasteAsBookmark' : 'pasteAsEmbed')}</span>
              </button>
            ))}
          </div>
        </MenuSurface>,
        portalRoot,
      )}
      {portalRoot && linkPop && !readOnly && createPortal(
        <div className={css.pop} data-popover-portal="" contentEditable={false} style={{ position: 'fixed', left: Math.max(8, Math.min(linkPop.x - 140, innerWidth - 296)), top: linkPop.y, zIndex: 1110, width: 288, padding: 6 }}>
          <input
            autoFocus
            type="url"
            aria-label={formatLabels?.link}
            placeholder={formatLabels?.link}
            value={linkPop.url}
            style={{ width: '100%', height: 'var(--dsw-control-h-sm)', padding: '0 var(--dsw-space-2)', border: 'var(--dsw-border-width) solid var(--dsw-border-default)', borderRadius: 'var(--dsw-radius-8)', background: 'var(--dsw-bg-canvas)', color: 'var(--dsw-text-1)' }}
            onChange={(e) => { setLinkPop({ ...linkPop, url: e.target.value }) }}
            onKeyDown={(e) => {
              e.stopPropagation()
              if (isComposingKey(e)) return
              if (e.key === 'Escape') {
                e.preventDefault()
                const { block, to } = linkPop
                setLinkPop(null)
                if (root.current) place(block, to, root.current)
              } else if (e.key === 'Enter') {
                e.preventDefault()
                applyLink()
              }
            }}
          />
        </div>,
        portalRoot,
      )}
      {portalRoot && selBar && formatLabels && !readOnly && createPortal(
        <div className={css.pop} data-popover-portal="" role="toolbar" contentEditable={false} style={{ position: 'fixed', left: Math.max(8, Math.min(selBar.x - 110, innerWidth - 240)), top: selBar.y, zIndex: 1110, display: 'inline-flex', alignItems: 'center', gap: 2, padding: 4 }}>
          <button type="button" className={css.ibtn} data-size="xs" aria-label={formatLabels.bold} title={formatLabels.bold} onMouseDown={(e) => { e.preventDefault(); applyFormat('bold') }}><Bold size={14} /></button>
          <button type="button" className={css.ibtn} data-size="xs" aria-label={formatLabels.italic} title={formatLabels.italic} onMouseDown={(e) => { e.preventDefault(); applyFormat('italic') }}><Italic size={14} /></button>
          <button type="button" className={css.ibtn} data-size="xs" aria-label={formatLabels.strike} title={formatLabels.strike} onMouseDown={(e) => { e.preventDefault(); applyFormat('strike') }}><Strikethrough size={14} /></button>
          <button type="button" className={css.ibtn} data-size="xs" aria-label={formatLabels.code} title={formatLabels.code} onMouseDown={(e) => { e.preventDefault(); applyFormat('code') }}><Code size={14} /></button>
          <button type="button" className={css.ibtn} data-size="xs" aria-label={formatLabels.link} title={formatLabels.link} onMouseDown={(e) => { e.preventDefault(); applyFormat('link') }}><Link2 size={14} /></button>
          {onCommentSelection && <button type="button" className={css.ibtn} data-size="xs" aria-label={formatLabels.comment} title={formatLabels.comment} onMouseDown={(e) => { e.preventDefault(); const range = { block: selBar.block, from: selBar.from, to: selBar.to, quote: selBar.quote }; setSelBar(null); onCommentSelection(range) }}><MessageSquare size={14} /></button>}
        </div>,
        portalRoot,
      )}
    </div>
  )
}

/** Range over `[from, to)` of a block's text, or null when the block or offsets are gone. */
function rangeIn(root: HTMLElement, id: string, from: number, to: number): Range | null {
  const te = root.querySelector<HTMLElement>(`:scope > [data-be-row][data-id="${id}"] > [data-be-text]`); if (!te) return null
  if (!hasRichDom(te)) {
    const w = document.createTreeWalker(te, NodeFilter.SHOW_TEXT); let acc = 0; let sn: Node | null = null; let so = 0
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const len = n.textContent!.length
      if (!sn && from <= acc + len) { sn = n; so = from - acc }
      if (sn && to <= acc + len) { const r = document.createRange(); r.setStart(sn, so); r.setEnd(n, to - acc); return r }
      acc += len
    }
    return null
  }
  let acc = 0; let sn: Node | null = null; let so = 0
  for (let idx = 0; idx < te.childNodes.length; idx += 1) {
    const child = te.childNodes[idx]!
    if (child.nodeType === Node.TEXT_NODE) {
      const txt = child.textContent ?? ''
      const len = txt.replace(/\u200B/g, '').length
      if (!sn && from <= acc + len) { sn = child; so = domOffsetInTextNode(txt, from - acc) }
      if (sn && to <= acc + len) { const r = document.createRange(); r.setStart(sn, so); r.setEnd(child, domOffsetInTextNode(txt, to - acc)); return r }
      acc += len
    } else if (child.nodeType === Node.ELEMENT_NODE) {
      const len = nodeMarkdownLength(child)
      if (!sn && from <= acc + len) { sn = te; so = idx }
      if (sn && to <= acc + len) { const r = document.createRange(); r.setStart(sn, so); r.setEnd(te, idx + 1); return r }
      acc += len
    }
  }
  return null
}
/** An inline comment mark: block id, offsets, and whether the anchor is detached. */
export interface EditorMark { id: string; block: string; from: number; to: number; detached?: boolean | undefined }

/** Block text node: syncs plain text, formatted inline runs, and atomic `data-inline-raw` chips only when Markdown or chip metadata diverges from DOM, so typing never resets the caret. */
function BlockText({ id, text, ph, done, readOnly, isCode, theme, renderInlineChip }: { id: string; text: string; ph: string; done?: boolean | undefined; readOnly?: boolean | undefined; isCode?: boolean | undefined; theme: LabTheme; renderInlineChip?: ((token: InlineRefToken) => InlineChipSpec) | undefined }) {
  const ref = useRef<HTMLDivElement>(null)
  const [entityMounts, setEntityMounts] = useState<EntityPortalMount[]>([])
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const segments = isCode ? null : parseInlineSegments(text)
    const hasRich = segments !== null && segments.some(seg => seg.token !== null || seg.format !== undefined)
    if (!hasRich) {
      if (hasRichDom(el) || el.textContent !== text) {
        el.textContent = text
        delete el.dataset.chipSig
      }
      el.dataset.synced = '1'
      setEntityMounts(prev => (prev.length === 0 ? prev : []))
      return
    }
    const sig = chipSignature(segments, theme, renderInlineChip)
    if (el.dataset.synced === '1' && readBlockMarkdown(el) === text && el.dataset.chipSig === sig) return
    const mounts = syncRichDom(el, segments, theme, renderInlineChip)
    setEntityMounts(mounts)
  }, [text, isCode, theme, renderInlineChip])
  return (
    <>
      <div ref={ref} data-be-text="" className={css.beText} contentEditable={readOnly ? false : true} suppressContentEditableWarning spellCheck={false} data-ph={ph} data-done={done || undefined} data-bid={id} />
      {entityChips(entityMounts)}
    </>
  )
}
/** Alias for a React node rendered by {@link BlockEditor}. */
export type { ReactNode as EditorNode }
