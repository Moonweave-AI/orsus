/* oxlint-disable @stylistic/max-len -- compact JSX keeps all Notion block cards readable in one module */
/**
 * Interactive Notion-grade block components rendered by DocPage's `special` callback:
 * rich basic blocks (`rich_toggle` with collapsible Markdown body, Shiki `rich_code` with 35+ languages/wrap/copy,
 * 6-tone icon-selectable `rich_callout`), media & links (Host-backed `uploadDocAsset` image/video/audio,
 * 4-mode `file` switcher with inline PDF/image/video/audio/code/markdown embed preview, 4-mode `bookmark` link switcher
 * with Host `unfurlUrl`), third-party `embed` (13 providers + generic HTTPS), `math` (KaTeX via `renderTexToReact`),
 * `mermaid` (live interactive diagram via `IntelligentArtifactBlock` with preview/code/split toggle),
 * 2-5 resizable `columns`, rich `tabs`, `toggle_h1..h3`, Host-persisted cross-page `synced` blocks with Copy & Sync,
 * `inline_db` / `linked_db` with persisted view config, `toc`, `breadcrumbs`, `button` (with `insert_template`),
 * and real Host-backed `ai_block` (4 presets, streaming, accept/regenerate/discard — zero mock).
 * @module @moonweaveai/orsus-experimental-client-ui-docs/NotionBlocks
 */

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  AlertOctagon, AlertTriangle, AlignCenter, AlignLeft, AlignRight, ArrowRight, Bookmark, Check, ChevronDown,
  ChevronRight, Code2, Columns2, Copy, Database, Download, ExternalLink, Eye, File as FileIcon, FilePlus2, FileText,
  Film, GitBranch, GitPullRequest, Globe, Heading1, Heading2, Heading3, Image as ImageIcon, Info, Lightbulb, Link2,
  List, ListChecks, ListOrdered, Loader2, Minus, Music, Pencil, Play, Plus, Quote, RefreshCw, RotateCcw, Search,
  Settings2, Sigma, Sparkles, Square, Trash2, Type, Upload, WrapText, X, ZoomIn,
} from 'lucide-react'
import {
  CodeBlock, FileTypeIcon, IntelligentArtifactBlock, MarkdownText, defaultIntelligentMarkdownLabels,
  intelligentUiEn, intelligentUiZh, kit, renderTexToReact, resolveIntelligentUiLabels, writeClipboard, Button,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { AiBlockPreset } from './ai-runner.ts'
import { extractDocAssetId, type DocsController } from './controller.ts'
import { DatabaseSurface, type DbViewConfig } from './DatabaseSurface.tsx'
import { getCustomTemplates, templateBody, type BuiltinTemplateId } from './Dialogs.tsx'
import { EmbeddedDocumentViewer } from './EmbeddedDocumentViewer.tsx'
import { normalizeEmbedUrl, type EmbedProviderId } from './embed-providers.ts'
import type { DocsKey, DocsT } from './locales.ts'
import { newBlockId, parseBlockPayload, parseBlocks, serializeBlocks, type Block } from './markdown.ts'
import { renderInline } from './Rich.tsx'
import { buildTree, docIcon, flatten } from './tree.ts'
import type { DbViewKind, DocAssetPayload, DocEntity, Person, SyncedBlockEntity } from './types.ts'
import css from './Docs.module.css'

const { Badge, BlockEditor, IconButton, searchEmojiCatalog } = kit

/* ---------- Shared reactive store for Synced Blocks across pages ---------- */
const syncedMap = new Map<string, string>()
const syncedListeners = new Set<() => void>()

function subscribeSynced(listener: () => void): () => void {
  syncedListeners.add(listener)
  return () => { syncedListeners.delete(listener) }
}

/**
 * Update the shared text of a synced block id so every mounted instance updates immediately.
 * @param syncId - shared synced block identifier.
 * @param text - updated synced text.
 */
export function setSyncedBlockText(syncId: string, text: string): void {
  if (syncedMap.get(syncId) === text) return
  syncedMap.set(syncId, text)
  for (const listener of syncedListeners) listener()
}

/**
 * Read the current shared text of a synced block id.
 * @param syncId - shared synced block identifier.
 * @returns stored text, or undefined if not yet seeded.
 */
export function getSyncedBlockText(syncId: string): string | undefined {
  return syncedMap.get(syncId)
}

/* ---------- Curated constants for Basic & Advanced Blocks ---------- */

/** Curated language options exposed in the Shiki Code block selector (35 languages including Mermaid). */
export const CODE_BLOCK_LANGUAGES = [
  'plaintext', 'typescript', 'tsx', 'javascript', 'jsx', 'python', 'bash', 'json', 'yaml', 'toml',
  'sql', 'html', 'css', 'scss', 'markdown', 'go', 'rust', 'java', 'kotlin', 'swift',
  'c', 'cpp', 'csharp', 'php', 'ruby', 'dart', 'scala', 'r', 'lua', 'graphql',
  'dockerfile', 'diff', 'xml', 'regex', 'mermaid',
] as const

const LANG_ALIASES: ReadonlyMap<string, string> = new Map([
  ['', 'plaintext'],
  ['plain', 'plaintext'],
  ['text', 'plaintext'],
  ['txt', 'plaintext'],
  ['ts', 'typescript'],
  ['js', 'javascript'],
  ['py', 'python'],
  ['sh', 'bash'],
  ['shell', 'bash'],
  ['zsh', 'bash'],
  ['yml', 'yaml'],
  ['md', 'markdown'],
  ['rs', 'rust'],
  ['kt', 'kotlin'],
  ['cs', 'csharp'],
  ['rb', 'ruby'],
  ['c++', 'cpp'],
  ['c#', 'csharp'],
])

function normalizeCodeLang(raw: string | undefined): string {
  const lower = (raw ?? '').trim().toLowerCase()
  return LANG_ALIASES.get(lower) ?? (lower === '' ? 'plaintext' : lower)
}

/** Semantic color tones supported by Callout blocks. */
export const CALLOUT_TONES = ['note', 'tip', 'warning', 'danger', 'info', 'neutral'] as const

/** Curated stock photo cards offered in ImageBlockCard's Stock Photos tab (zero external network dependency). */
const STOCK_PHOTOS: readonly { readonly id: string; readonly titleKey: DocsKey; readonly tags: string; readonly url: string }[] = [
  {
    id: 'aurora',
    titleKey: 'block.media.stock.aurora',
    tags: 'aurora sky gradient minimal abstract cover',
    url: 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 450"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%25" stop-color="%231e3a8a"/><stop offset="50%25" stop-color="%230d9488"/><stop offset="100%25" stop-color="%236366f1"/></linearGradient></defs><rect width="800" height="450" fill="url(%23g)"/></svg>',
  },
  {
    id: 'mountain',
    titleKey: 'block.media.stock.mountain',
    tags: 'mountain nature landscape blue peak',
    url: 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 450"><rect width="800" height="450" fill="%23dbeafe"/><path d="M0 360 L210 150 L410 310 L590 120 L800 320 L800 450 L0 450 Z" fill="%233b82f6" opacity="0.55"/><path d="M0 400 L170 230 L360 360 L560 200 L800 370 L800 450 L0 450 Z" fill="%231d4ed8" opacity="0.7"/></svg>',
  },
  {
    id: 'sunset',
    titleKey: 'block.media.stock.sunset',
    tags: 'sunset warm orange pink dusk desert',
    url: 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 450"><defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0%25" stop-color="%23fb923c"/><stop offset="60%25" stop-color="%23f43f5e"/><stop offset="100%25" stop-color="%234c1d95"/></linearGradient></defs><rect width="800" height="450" fill="url(%23s)"/><circle cx="400" cy="240" r="78" fill="%23fef08a" opacity="0.88"/></svg>',
  },
  {
    id: 'forest',
    titleKey: 'block.media.stock.forest',
    tags: 'forest green nature botanical calm',
    url: 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 450"><defs><linearGradient id="f" x1="0" y1="0" x2="1" y2="1"><stop offset="0%25" stop-color="%23064e3b"/><stop offset="100%25" stop-color="%2310b981"/></linearGradient></defs><rect width="800" height="450" fill="url(%23f)"/></svg>',
  },
  {
    id: 'grid',
    titleKey: 'block.media.stock.grid',
    tags: 'architecture tech blueprint workspace grid code',
    url: 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 450"><rect width="800" height="450" fill="%230f172a"/><path d="M0 90H800M0 180H800M0 270H800M0 360H800M160 0V450M320 0V450M480 0V450M640 0V450" stroke="%2338bdf8" stroke-opacity="0.24" stroke-width="1.5"/></svg>',
  },
  {
    id: 'ocean',
    titleKey: 'block.media.stock.ocean',
    tags: 'ocean water waves sea cyan blue',
    url: 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 450"><defs><linearGradient id="o" x1="0" y1="0" x2="1" y2="1"><stop offset="0%25" stop-color="%230284c7"/><stop offset="100%25" stop-color="%2306b6d4"/></linearGradient></defs><rect width="800" height="450" fill="url(%23o)"/></svg>',
  },
] as const

/** Display modes for the unified 4-mode Link / Bookmark switcher. */
export type LinkDisplayMode = 'url' | 'mention' | 'preview' | 'bookmark'

/** Display modes for the unified 4-mode File attachment switcher. */
export type FileDisplayMode = 'embed' | 'card' | 'mention' | 'url'

const LINK_DISPLAY_MODES: readonly LinkDisplayMode[] = ['url', 'mention', 'preview', 'bookmark']
const FILE_DISPLAY_MODES: readonly FileDisplayMode[] = ['embed', 'card', 'mention', 'url']
const AI_PRESETS: readonly AiBlockPreset[] = ['meeting_notes', 'summary', 'action_items', 'custom']
const BUILTIN_TEMPLATE_IDS: readonly BuiltinTemplateId[] = ['meeting', 'brief', 'runbook', 'decision', 'checklist']

const MIN_COLUMNS = 2
const MAX_COLUMNS = 6
const MIN_COLUMN_PCT = 10

/* ---------- URL, media, and file helpers ---------- */

function parseVideoEmbed(rawUrl: string): { readonly kind: 'iframe'; readonly src: string } | { readonly kind: 'video'; readonly src: string } | null {
  const url = rawUrl.trim()
  if (url === '') return null
  const yt = /(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/)([A-Za-z0-9_-]{6,})/.exec(url)
  if (yt) return { kind: 'iframe', src: `https://www.youtube.com/embed/${yt[1]}` }
  const bili = /bilibili\.com\/video\/(BV[A-Za-z0-9]+)/.exec(url)
  if (bili) return { kind: 'iframe', src: `https://player.bilibili.com/player.html?bvid=${bili[1]}&high_quality=1` }
  const vimeo = /vimeo\.com\/(\d+)/.exec(url)
  if (vimeo) return { kind: 'iframe', src: `https://player.vimeo.com/video/${vimeo[1]}` }
  const loom = /loom\.com\/(?:share|embed)\/([A-Za-z0-9]+)/.exec(url)
  if (loom) return { kind: 'iframe', src: `https://www.loom.com/embed/${loom[1]}` }
  if (/^(?:https?:\/\/|data:video\/|blob:|orsus:\/\/doc_asset\/)/i.test(url)) return { kind: 'video', src: url }
  return null
}

function safeHref(raw: string): string | null {
  const trimmed = raw.trim()
  if (trimmed === '') return null
  if (/^https?:\/\//i.test(trimmed)) return trimmed
  if (/^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/.test(trimmed)) return `https://${trimmed}`
  return null
}

function domainOf(raw: string): string {
  try {
    return new URL(safeHref(raw) ?? raw).hostname
  } catch (err) {
    void err
    return raw
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function readFileAsDataUrl(file: File): Promise<{ readonly dataUrl: string; readonly base64: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result !== 'string') {
        reject(new Error('non-string file read'))
        return
      }
      const comma = reader.result.indexOf(',')
      const base64 = comma >= 0 ? reader.result.slice(comma + 1) : reader.result
      resolve({ dataUrl: reader.result, base64 })
    }
    reader.onerror = () => { reject(new Error('file read failed')) }
    reader.readAsDataURL(file)
  })
}

type FilePreviewKind = 'pdf' | 'image' | 'video' | 'audio' | 'markdown' | 'code' | 'none'

const CODE_FILE_EXTS: Readonly<Record<string, string>> = {
  ts: 'typescript', tsx: 'tsx', js: 'javascript', jsx: 'jsx', mjs: 'javascript', cjs: 'javascript',
  py: 'python', sh: 'bash', bash: 'bash', zsh: 'bash', json: 'json', yaml: 'yaml', yml: 'yaml',
  toml: 'toml', sql: 'sql', html: 'html', htm: 'html', css: 'css', scss: 'scss',
  go: 'go', rs: 'rust', java: 'java', kt: 'kotlin', swift: 'swift', c: 'c', cpp: 'cpp', h: 'c',
  cs: 'csharp', php: 'php', rb: 'ruby', xml: 'xml', csv: 'plaintext', txt: 'plaintext', log: 'plaintext',
  graphql: 'graphql', gql: 'graphql', diff: 'diff', patch: 'diff',
}

function classifyFilePreview(name: string, mime: string): { readonly kind: FilePreviewKind; readonly codeLang?: string } {
  const lowerMime = mime.toLowerCase()
  const ext = name.includes('.') ? (name.split('.').pop()?.toLowerCase() ?? '') : ''
  if (lowerMime.includes('pdf') || ext === 'pdf') return { kind: 'pdf' }
  if (lowerMime.startsWith('image/') || ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif'].includes(ext)) return { kind: 'image' }
  if (lowerMime.startsWith('video/') || ['mp4', 'webm', 'mov', 'ogg', 'm4v'].includes(ext)) return { kind: 'video' }
  if (lowerMime.startsWith('audio/') || ['mp3', 'wav', 'm4a', 'flac', 'aac', 'oga'].includes(ext)) return { kind: 'audio' }
  if (lowerMime.includes('markdown') || ext === 'md' || ext === 'markdown') return { kind: 'markdown' }
  const mapped = CODE_FILE_EXTS[ext]
  if (mapped !== undefined) return { kind: 'code', codeLang: mapped }
  if (lowerMime.startsWith('text/') || lowerMime.includes('json') || lowerMime.includes('xml') || lowerMime.includes('javascript')) {
    return { kind: 'code', codeLang: lowerMime.includes('json') ? 'json' : 'plaintext' }
  }
  return { kind: 'none' }
}

function useResolvedDocAsset(
  url: string,
  assetId: string | undefined,
  commands: DocsController | undefined,
): { readonly src: string; readonly loading: boolean; readonly asset: DocAssetPayload | null } {
  const resolvedId = assetId && assetId.trim() !== '' ? assetId.trim() : extractDocAssetId(url)
  const isDocAsset = resolvedId !== '' && (assetId !== undefined || url.startsWith('orsus://doc_asset/'))
  const cached = isDocAsset && typeof commands?.getCachedDocAsset === 'function'
    ? commands.getCachedDocAsset(resolvedId) ?? null
    : null
  const [loaded, setLoaded] = useState<DocAssetPayload | null>(cached)
  const [loading, setLoading] = useState<boolean>(isDocAsset && cached?.dataUrl === undefined)

  useEffect(() => {
    if (!isDocAsset) {
      setLoaded(null)
      setLoading(false)
      return
    }
    const freshCached = typeof commands?.getCachedDocAsset === 'function'
      ? commands.getCachedDocAsset(resolvedId) ?? null
      : null
    if (freshCached !== null && freshCached.dataUrl !== undefined) {
      setLoaded(freshCached)
      setLoading(false)
      return
    }
    if (typeof commands?.getDocAsset !== 'function') {
      setLoading(false)
      return
    }
    let cancelled = false
    setLoading(true)
    void commands.getDocAsset(resolvedId, true).then((asset) => {
      if (cancelled) return
      setLoaded(asset)
      setLoading(false)
    })
    return () => { cancelled = true }
  }, [isDocAsset, resolvedId, commands])

  if (!isDocAsset) return { src: url, loading: false, asset: null }
  return { src: loaded?.dataUrl ?? cached?.dataUrl ?? '', loading, asset: loaded ?? cached }
}

function normalizeColumnWidths(count: number, widths?: readonly number[]): number[] {
  const safeCount = Math.min(MAX_COLUMNS, Math.max(MIN_COLUMNS, count))
  if (widths !== undefined && widths.length === safeCount) {
    const valid = widths.every(w => typeof w === 'number' && Number.isFinite(w) && w >= MIN_COLUMN_PCT)
    if (valid) {
      const total = widths.reduce((sum, w) => sum + w, 0)
      if (total > 0) return widths.map(w => Math.round((w / total) * 1000) / 10)
    }
  }
  const even = Math.round((100 / safeCount) * 10) / 10
  return Array.from({ length: safeCount }, () => even)
}

function providerLabelKey(provider: EmbedProviderId): DocsKey {
  switch (provider) {
    case 'pdf': return 'block.embed.provider.pdf'
    case 'google-drive': return 'block.embed.provider.google-drive'
    case 'google-docs': return 'block.embed.provider.google-docs'
    case 'google-sheets': return 'block.embed.provider.google-sheets'
    case 'google-slides': return 'block.embed.provider.google-slides'
    case 'google-forms': return 'block.embed.provider.google-forms'
    case 'google-maps': return 'block.embed.provider.google-maps'
    case 'onedrive-office': return 'block.embed.provider.onedrive-office'
    case 'figma': return 'block.embed.provider.figma'
    case 'miro': return 'block.embed.provider.miro'
    case 'excalidraw': return 'block.embed.provider.excalidraw'
    case 'whimsical': return 'block.embed.provider.whimsical'
    case 'canva': return 'block.embed.provider.canva'
    case 'jira': return 'block.embed.provider.jira'
    case 'trello': return 'block.embed.provider.trello'
    case 'spotify': return 'block.embed.provider.spotify'
    case 'soundcloud': return 'block.embed.provider.soundcloud'
    case 'github-gist': return 'block.embed.provider.github-gist'
    case 'github-repo': return 'block.embed.provider.github-repo'
    case 'codepen': return 'block.embed.provider.codepen'
    case 'typeform': return 'block.embed.provider.typeform'
    case 'youtube': return 'block.embed.provider.youtube'
    case 'vimeo': return 'block.embed.provider.vimeo'
    case 'bilibili': return 'block.embed.provider.bilibili'
    case 'loom': return 'block.embed.provider.loom'
    case 'generic': return 'block.embed.provider.generic'
  }
}

/* ---------- Recursive Nested Block Editor Container ---------- */

function toNestedBlocks(markdown: string, children?: readonly Block[]): kit.Block[] {
  if (children !== undefined && children.length > 0) {
    return children.map(b => ({
      id: b.id,
      type: b.type,
      text: b.text,
      ...(b.checked === undefined ? {} : { checked: b.checked }),
      ...(b.indent === undefined ? {} : { indent: b.indent }),
    }))
  }
  const parsed = parseBlocks(markdown)
  return parsed.length > 0 ? parsed : [{ id: newBlockId(), type: 'p', text: '' }]
}

function toMarkdownBlock(b: kit.Block): Block {
  return {
    id: b.id,
    type: b.type as Block['type'],
    text: b.text,
    ...(b.checked === undefined ? {} : { checked: b.checked }),
    ...(b.lang === undefined ? {} : { lang: b.lang }),
    ...(b.tone === undefined ? {} : { tone: b.tone }),
    ...(b.indent === undefined ? {} : { indent: b.indent }),
  }
}

/**
 * Recursive nested block editor container powered by `lab.BlockEditor` with `/` slash commands,
 * `@` mentions, `[[` wikilinks, and full backward compatibility with string Markdown payloads.
 */
function NestedBlockEditor({
  value,
  childrenBlocks,
  people,
  docs,
  t,
  placeholder,
  ariaLabel,
  onChange,
  onOpen,
  onOpenFile,
  onOpenTask,
}: {
  readonly value: string
  readonly childrenBlocks?: readonly Block[]
  readonly people: readonly Person[]
  readonly docs: readonly DocEntity[]
  readonly t: DocsT
  readonly placeholder?: string
  readonly ariaLabel?: string
  readonly onChange: (nextMarkdown: string, nextBlocks: readonly Block[]) => void
  readonly onOpen: (id: string) => void
  readonly onOpenFile?: (id: string) => void
  readonly onOpenTask?: (id: string) => void
}): ReactNode {
  const [blocks, setBlocks] = useState<kit.Block[]>(() => toNestedBlocks(value, childrenBlocks))
  const [syncEpoch, setSyncEpoch] = useState(0)
  const lastSerializedRef = useRef<string>(value)

  useEffect(() => {
    if (value !== lastSerializedRef.current) {
      lastSerializedRef.current = value
      setBlocks(toNestedBlocks(value, childrenBlocks))
      setSyncEpoch(e => e + 1)
    }
  }, [value, childrenBlocks])

  const slashItems = useMemo<kit.SlashItem[]>(() => [
    { type: 'p', icon: Type, label: t('slash.desc.p') },
    { type: 'h1', icon: Heading1, label: t('slash.desc.h1') },
    { type: 'h2', icon: Heading2, label: t('slash.desc.h2') },
    { type: 'h3', icon: Heading3, label: t('slash.desc.h3') },
    { type: 'bullet', icon: List, label: t('slash.desc.bullet') },
    { type: 'num', icon: ListOrdered, label: t('slash.desc.num') },
    { type: 'todo', icon: ListChecks, label: t('slash.desc.todo') },
    { type: 'quote', icon: Quote, label: t('slash.desc.quote') },
    { type: 'callout', icon: Info, label: t('slash.desc.callout') },
    { type: 'code', icon: Code2, label: t('slash.desc.code') },
    { type: 'divider', icon: Minus, label: t('slash.desc.divider') },
  ], [t])

  const mentionItems = useMemo<readonly kit.MentionCandidate[]>(() => people.map(person => ({
    id: person.id,
    name: person.name,
    kind: person.kind,
  })), [people])

  const wikilinkItems = useMemo<readonly kit.WikilinkCandidate[]>(() => docs
    .filter(d => d.trashed !== true)
    .map(d => ({ id: d.id, title: d.title, kind: d.kind })), [docs])

  return (
    <div
      className={css.nbNestedEditor}
      data-nested-editor=""
      aria-label={ariaLabel}
      onKeyDown={(e) => { e.stopPropagation() }}
    >
      <BlockEditor
        key={syncEpoch}
        value={blocks}
        onChange={(next) => {
          const normalized = next.length > 0 ? next : [{ id: newBlockId(), type: 'p', text: '' }]
          setBlocks(normalized)
          const asBlocks = normalized.map(toMarkdownBlock)
          const serialized = serializeBlocks(asBlocks)
          lastSerializedRef.current = serialized
          onChange(serialized, asBlocks)
        }}
        slashItems={slashItems}
        mentionItems={mentionItems}
        wikilinkItems={wikilinkItems}
        placeholder={placeholder ?? t('block.nested.placeholder')}
        onClickRef={(token) => {
          if (token.kind === 'page' || token.kind === 'wiki') onOpen(token.entityId ?? token.target)
          else if (token.kind === 'file' && onOpenFile !== undefined) onOpenFile(token.entityId ?? token.target)
          else if (token.kind === 'task' && onOpenTask !== undefined) onOpenTask(token.entityId ?? token.target)
        }}
      />
    </div>
  )
}

/* ---------- Props ---------- */

/** Props passed to {@link NotionSpecialBlock}. */
export interface NotionSpecialBlockProps {
  readonly block: Block
  readonly blocks: readonly Block[]
  readonly doc: DocEntity
  readonly docs: readonly DocEntity[]
  readonly people: readonly Person[]
  /** Live Host-persisted synced blocks from `workspaceStore.view('synced_block')`. */
  readonly syncedBlocks?: readonly SyncedBlockEntity[]
  readonly t: DocsT
  readonly lang: string
  readonly now: number
  readonly commands: DocsController
  readonly onOpen: (id: string) => void
  readonly onOpenFile?: (id: string) => void
  readonly onOpenTask?: (id: string) => void
  readonly onUpdateBlock: (id: string, nextText: string) => void
  /** Patch structured block fields (`text`, `body`, `open`, `lang`, `tone`, `icon`) for rich basic blocks. */
  readonly onUpdateBlockFields?: (id: string, patch: Partial<Block>) => void
  /** Convert a block into another block type (e.g. `toggle_h1` -> `h1`). */
  readonly onConvertBlock?: (id: string, nextBlock: Block) => void
  readonly onInsertAfter: (id: string, inserted: readonly Block[]) => void
  /** Replace this block in place with one or more blocks (used by AI Block "Insert into page"). */
  readonly onReplaceBlock?: (id: string, inserted: readonly Block[]) => void
}

/* ---------- Basic Rich Blocks: Toggle, Shiki Code, Callout ---------- */

function ToggleBlockCard({
  block, people, docs, t, onOpen, onOpenFile, onOpenTask, onPatch,
}: {
  readonly block: Block
  readonly people: readonly Person[]
  readonly docs: readonly DocEntity[]
  readonly t: DocsT
  readonly onOpen: (id: string) => void
  readonly onOpenFile?: (id: string) => void
  readonly onOpenTask?: (id: string) => void
  readonly onPatch: (patch: Partial<Block>) => void
}): ReactNode {
  const isOpen = block.open !== false
  const body = block.body ?? ''
  const [editingTitle, setEditingTitle] = useState(block.text === '')

  return (
    <div className={css.nbRichToggle} data-open={isOpen || undefined}>
      <div className={css.nbRichToggleHead}>
        <button
          type="button"
          className={css.nbToggleBtn}
          aria-expanded={isOpen}
          aria-label={t('block.toggle.expand')}
          onClick={() => { onPatch({ open: !isOpen }) }}
        >
          {isOpen ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
        </button>
        {editingTitle || block.text === '' ? (
          <input
            type="text"
            className={css.nbRichToggleTitleInput}
            value={block.text}
            placeholder={t('block.toggle.summaryPh')}
            aria-label={t('block.toggle.summaryPh')}
            autoFocus={editingTitle && block.text !== ''}
            onChange={(e) => { onPatch({ text: e.target.value }) }}
            onBlur={() => { if (block.text.trim() !== '') setEditingTitle(false) }}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); setEditingTitle(false); onPatch({ open: true }) } }}
          />
        ) : (
          <div
            className={css.nbRichToggleTitle}
            onClick={(e) => {
              if ((e.target as HTMLElement | null)?.closest('a, button, [data-entity-chip]') !== null) return
              setEditingTitle(true)
            }}
          >
            {renderInline(block.text, people, docs, onOpen, onOpenFile, onOpenTask)}
          </div>
        )}
      </div>
      {isOpen && (
        <div className={css.nbRichToggleBodyWrap}>
          <NestedBlockEditor
            value={body}
            people={people}
            docs={docs}
            t={t}
            placeholder={t('block.toggle.bodyPh')}
            ariaLabel={t('block.toggle.bodyPh')}
            onOpen={onOpen}
            {...(onOpenFile === undefined ? {} : { onOpenFile })}
            {...(onOpenTask === undefined ? {} : { onOpenTask })}
            onChange={(nextMd) => { onPatch({ body: nextMd }) }}
          />
        </div>
      )}
    </div>
  )
}

function CodeBlockCard({
  block, lang, t, onPatch,
}: {
  readonly block: Block
  readonly lang: string
  readonly t: DocsT
  readonly onPatch: (patch: Partial<Block>) => void
}): ReactNode {
  const codeLang = normalizeCodeLang(block.lang)
  const [editing, setEditing] = useState(block.text.trim() === '')
  const [wrapped, setWrapped] = useState(false)
  const [copied, setCopied] = useState(false)
  const [mermaidPreview, setMermaidPreview] = useState(false)

  const handleCopy = (): void => {
    void writeClipboard(block.text).then((ok) => {
      if (!ok) return
      setCopied(true)
      window.setTimeout(() => { setCopied(false) }, 1400)
    })
  }

  return (
    <div className={css.nbCodeCard} data-code-lang={codeLang}>
      <div className={css.nbCodeHead}>
        <Code2 size={13} className={css.dim} />
        <select
          className={css.nbCodeLangSelect}
          aria-label={t('block.code.language')}
          value={CODE_BLOCK_LANGUAGES.includes(codeLang as (typeof CODE_BLOCK_LANGUAGES)[number]) ? codeLang : 'plaintext'}
          onChange={(e) => {
            const next = e.target.value
            onPatch({ lang: next === 'plaintext' ? undefined : next })
            if (next !== 'mermaid') setMermaidPreview(false)
          }}
        >
          {CODE_BLOCK_LANGUAGES.map(l => (
            <option key={l} value={l}>{l}</option>
          ))}
        </select>
        <span className={css.grow} />
        {codeLang === 'mermaid' && (
          <Button
            variant="ghost"
            size="xs"
            icon={mermaidPreview ? <Code2 size={14} /> : <Eye size={14} />}
            onClick={() => { setMermaidPreview(v => !v); setEditing(false) }}
          >
            {mermaidPreview ? t('block.mermaid.code') : t('block.mermaid.preview')}
          </Button>
        )}
        <button
          type="button"
          className={css.nbCodeToolBtn}
          aria-label={t('block.code.wrap')}
          aria-pressed={wrapped}
          data-on={wrapped || undefined}
          onClick={() => { setWrapped(v => !v) }}
        >
          <WrapText size={12} />
          <span>{t('block.code.wrap')}</span>
        </button>
        <button
          type="button"
          className={css.nbCodeToolBtn}
          aria-label={editing ? t('done') : t('block.code.edit')}
          onClick={() => { setEditing(v => !v); setMermaidPreview(false) }}
        >
          <Pencil size={12} />
          <span>{editing ? t('done') : t('block.code.edit')}</span>
        </button>
        <button
          type="button"
          className={css.nbCodeToolBtn}
          aria-label={copied ? t('copied') : t('copy')}
          onClick={handleCopy}
        >
          {copied ? <Check size={12} /> : <Copy size={12} />}
          <span>{copied ? t('copied') : t('copy')}</span>
        </button>
      </div>
      {editing ? (
        <div className={css.nbCodeLiveWrap} data-wrap={wrapped || undefined}>
          <div className={css.nbCodeLiveBackdrop} aria-hidden="true">
            <CodeBlock
              code={block.text || ' '}
              lang={codeLang === 'plaintext' ? undefined : codeLang}
              showHeader={false}
              wrap={wrapped}
              copyLabel={t('copy')}
              copiedLabel={t('copied')}
            />
          </div>
          <textarea
            className={css.nbCodeLiveOverlay}
            data-wrap={wrapped || undefined}
            aria-label={t('block.code.editor')}
            value={block.text}
            placeholder={t('block.code.placeholder')}
            rows={Math.max(4, block.text.split('\n').length + 1)}
            spellCheck={false}
            onChange={(e) => { onPatch({ text: e.target.value }) }}
            onKeyDown={(e) => {
              if (e.key === 'Tab') {
                e.preventDefault()
                const target = e.currentTarget
                const start = target.selectionStart
                const end = target.selectionEnd
                const next = `${block.text.slice(0, start)}  ${block.text.slice(end)}`
                onPatch({ text: next })
                requestAnimationFrame(() => { target.selectionStart = start + 2; target.selectionEnd = start + 2 })
              } else if (e.key === 'Escape' && block.text.trim() !== '') {
                e.preventDefault()
                setEditing(false)
              }
            }}
          />
        </div>
      ) : codeLang === 'mermaid' && mermaidPreview ? (
        <div className={css.nbCodeMermaid}>
          <IntelligentArtifactBlock
            kind="mermaid"
            code={block.text}
            streaming={false}
            labels={resolveIntelligentUiLabels(lang.startsWith('zh') ? intelligentUiZh : intelligentUiEn)}
            copyLabel={t('copy')}
            copiedLabel={t('copied')}
          />
        </div>
      ) : (
        <div
          className={css.nbCodeView}
          data-wrap={wrapped || undefined}
          onDoubleClick={() => { setEditing(true) }}
        >
          <CodeBlock
            code={block.text}
            lang={codeLang === 'plaintext' ? undefined : codeLang}
            showHeader={false}
            wrap={wrapped}
            copyLabel={t('copy')}
            copiedLabel={t('copied')}
          />
        </div>
      )}
    </div>
  )
}

function defaultCalloutGlyph(tone: string): ReactNode {
  switch (tone) {
    case 'tip': return <Lightbulb size={15} />
    case 'warning': return <AlertTriangle size={15} />
    case 'danger': return <AlertOctagon size={15} />
    case 'neutral': return <Bookmark size={15} />
    case 'info':
    case 'note':
    default: return <Info size={15} />
  }
}

function CalloutBlockCard({
  block, people, docs, t, onOpen, onOpenFile, onOpenTask, onPatch,
}: {
  readonly block: Block
  readonly people: readonly Person[]
  readonly docs: readonly DocEntity[]
  readonly t: DocsT
  readonly onOpen: (id: string) => void
  readonly onOpenFile?: (id: string) => void
  readonly onOpenTask?: (id: string) => void
  readonly onPatch: (patch: Partial<Block>) => void
}): ReactNode {
  const tone = CALLOUT_TONES.includes((block.tone ?? 'note') as (typeof CALLOUT_TONES)[number])
    ? (block.tone as (typeof CALLOUT_TONES)[number])
    : 'note'
  const [pickerOpen, setPickerOpen] = useState(false)
  const [emojiQuery, setEmojiQuery] = useState('')
  const emojiMatches = useMemo(() => {
    const pinned = ['💡', '📌', '⚠️', '🚨', 'ℹ️', '📝', '✅', '🔥', '🚀', '✨', '🎯', '💬']
    const catalog = searchEmojiCatalog(emojiQuery, 48).map(e => e.emoji)
    if (emojiQuery.trim() !== '') return catalog
    return [...new Set([...pinned, ...catalog])].slice(0, 48)
  }, [emojiQuery])

  return (
    <div className={css.nbCallout} data-callout-tone={tone}>
      <div className={css.nbCalloutIconWrap}>
        <button
          type="button"
          className={css.nbCalloutIconBtn}
          aria-label={t('block.callout.style')}
          aria-expanded={pickerOpen}
          onClick={() => { setPickerOpen(v => !v); setEmojiQuery('') }}
        >
          {block.icon !== undefined && block.icon !== ''
            ? <span className={css.nbCalloutEmoji}>{block.icon}</span>
            : defaultCalloutGlyph(tone)}
        </button>
        {pickerOpen && (
          <div className={css.nbCalloutPop} role="dialog" aria-label={t('block.callout.style')}>
            <div className={css.nbCalloutToneRow}>
              {CALLOUT_TONES.map(toneKey => (
                <button
                  key={toneKey}
                  type="button"
                  className={css.nbCalloutToneBtn}
                  data-tone={toneKey}
                  data-on={tone === toneKey || undefined}
                  aria-label={t(`block.callout.tone.${toneKey}`)}
                  onClick={() => { onPatch({ tone: toneKey === 'note' ? undefined : toneKey }) }}
                >
                  {t(`block.callout.tone.${toneKey}`)}
                </button>
              ))}
            </div>
            <input
              type="text"
              className={css.nbInput}
              value={emojiQuery}
              placeholder={t('block.emoji.searchPh')}
              aria-label={t('block.emoji.searchPh')}
              onChange={(e) => { setEmojiQuery(e.target.value) }}
            />
            <div className={css.nbCalloutIcons}>
              {emojiMatches.map(glyph => (
                <button
                  key={glyph}
                  type="button"
                  className={css.nbCalloutPickGlyph}
                  data-on={block.icon === glyph || undefined}
                  aria-label={glyph}
                  onClick={() => { onPatch({ icon: glyph }); setPickerOpen(false) }}
                >
                  {glyph}
                </button>
              ))}
              {block.icon !== undefined && block.icon !== '' && (
                <button
                  type="button"
                  className={css.nbCalloutToneBtn}
                  onClick={() => { onPatch({ icon: undefined }); setPickerOpen(false) }}
                >
                  {t('icon.remove')}
                </button>
              )}
            </div>
          </div>
        )}
      </div>
      <div className={css.nbCalloutContent}>
        <NestedBlockEditor
          value={block.text}
          people={people}
          docs={docs}
          t={t}
          placeholder={t('block.callout.placeholder')}
          ariaLabel={t('block.callout.placeholder')}
          onOpen={onOpen}
          {...(onOpenFile === undefined ? {} : { onOpenFile })}
          {...(onOpenTask === undefined ? {} : { onOpenTask })}
          onChange={(nextMd) => { onPatch({ text: nextMd }) }}
        />
      </div>
    </div>
  )
}

/* ---------- Host-Persisted Cross-Page Synced Block ---------- */

function SyncedBlockCard({
  block, doc, docs, people, syncedBlocks, commands, t, onOpen, onOpenFile, onOpenTask, onUpdate,
}: {
  readonly block: Block
  readonly doc: DocEntity
  readonly docs: readonly DocEntity[]
  readonly people: readonly Person[]
  readonly syncedBlocks: readonly SyncedBlockEntity[]
  readonly commands: DocsController
  readonly t: DocsT
  readonly onOpen: (id: string) => void
  readonly onOpenFile?: (id: string) => void
  readonly onOpenTask?: (id: string) => void
  readonly onUpdate: (nextText: string) => void
}): ReactNode {
  const payload = parseBlockPayload<{ syncId: string; text: string }>(block.text, { syncId: `sync-${block.id}`, text: '' })
  const storeRecord = syncedBlocks.find(entry => entry.id === payload.syncId)
  const [copiedSync, setCopiedSync] = useState(false)
  const [linking, setLinking] = useState(false)
  const [linkDraft, setLinkDraft] = useState(payload.syncId)
  const saveTimerRef = useRef<ReturnType<typeof setTimeout>>()

  // Hydrate shared store from Host synced_block record or initial payload.
  useEffect(() => {
    if (storeRecord !== undefined) {
      setSyncedBlockText(payload.syncId, storeRecord.content)
      return
    }
    if (getSyncedBlockText(payload.syncId) === undefined && payload.text !== '') {
      setSyncedBlockText(payload.syncId, payload.text)
    }
    if (typeof commands.getSyncedBlock === 'function') {
      let cancelled = false
      void commands.getSyncedBlock(payload.syncId).then((remote) => {
        if (cancelled || remote === null) return
        setSyncedBlockText(payload.syncId, remote.content)
      })
      return () => { cancelled = true }
    }
    return undefined
  }, [payload.syncId, payload.text, storeRecord, commands])

  useEffect(() => () => { clearTimeout(saveTimerRef.current) }, [])

  const liveText = useSyncExternalStore(
    subscribeSynced,
    () => getSyncedBlockText(payload.syncId) ?? storeRecord?.content ?? payload.text,
  )

  const persistRemote = useCallback((syncId: string, content: string): void => {
    if (typeof commands.upsertSyncedBlock !== 'function') return
    const refs = new Set<string>(storeRecord?.referencedBy ?? [])
    refs.add(doc.id)
    void commands.upsertSyncedBlock({
      id: syncId,
      content,
      sourceDocId: storeRecord?.sourceDocId ?? doc.id,
      referencedBy: [...refs],
    })
  }, [commands, doc.id, storeRecord?.referencedBy, storeRecord?.sourceDocId])

  const handleCopyAndSync = (): void => {
    persistRemote(payload.syncId, liveText)
    const snippet = `:::synced ${JSON.stringify({ syncId: payload.syncId, text: liveText })}`
    void writeClipboard(snippet).then(() => {
      setCopiedSync(true)
      window.setTimeout(() => { setCopiedSync(false) }, 1600)
    })
  }

  const refCount = Math.max(1, storeRecord?.referencedBy?.length ?? 1)

  return (
    <div className={css.nbSynced} data-sync-id={payload.syncId}>
      <div className={css.nbSyncedHead}>
        <RefreshCw size={12} />
        <span>{t('block.synced.label')}</span>
        <Badge>{payload.syncId}</Badge>
        <span className={css.caption}>{t('block.synced.pages', { count: refCount })}</span>
        <span className={css.grow} />
        <button
          type="button"
          className={css.nbCodeToolBtn}
          aria-label={t('block.synced.copyAndSync')}
          onClick={handleCopyAndSync}
        >
          {copiedSync ? <Check size={12} /> : <Copy size={12} />}
          <span>{copiedSync ? t('block.synced.copied') : t('block.synced.copyAndSync')}</span>
        </button>
        <button
          type="button"
          className={css.nbCodeToolBtn}
          aria-label={t('block.synced.linkExisting')}
          onClick={() => { setLinkDraft(payload.syncId); setLinking(v => !v) }}
        >
          <Link2 size={12} />
          <span>{t('block.synced.linkExisting')}</span>
        </button>
      </div>
      {linking && (
        <div className={css.nbSyncedLinkRow}>
          <input
            type="text"
            className={css.nbInput}
            value={linkDraft}
            placeholder={t('block.synced.linkPh')}
            aria-label={t('block.synced.linkPh')}
            onChange={(e) => { setLinkDraft(e.target.value) }}
          />
          <Button
            variant="primary"
            size="xs"
            onClick={() => {
              const targetId = linkDraft.trim()
              if (targetId === '') return
              const existing = syncedBlocks.find(s => s.id === targetId)?.content ?? getSyncedBlockText(targetId) ?? liveText
              setSyncedBlockText(targetId, existing)
              onUpdate(JSON.stringify({ syncId: targetId, text: existing }))
              setLinking(false)
            }}
          >
            {t('block.apply')}
          </Button>
        </div>
      )}
      <NestedBlockEditor
        value={liveText}
        people={people}
        docs={docs}
        t={t}
        placeholder={t('block.synced.placeholder')}
        ariaLabel={t('block.synced.label')}
        onOpen={onOpen}
        {...(onOpenFile === undefined ? {} : { onOpenFile })}
        {...(onOpenTask === undefined ? {} : { onOpenTask })}
        onChange={(val) => {
          setSyncedBlockText(payload.syncId, val)
          onUpdate(JSON.stringify({ syncId: payload.syncId, text: val }))
          clearTimeout(saveTimerRef.current)
          saveTimerRef.current = setTimeout(() => { persistRemote(payload.syncId, val) }, 280)
        }}
      />
    </div>
  )
}

/* ---------- Media & Links: Image, Video, Audio, 4-Mode File, 4-Mode Bookmark, Embed ---------- */

interface MediaBlockCardProps {
  readonly block: Block
  readonly doc: DocEntity
  readonly commands: DocsController
  readonly t: DocsT
  readonly onUpdate: (nextText: string) => void
}

function ImageBlockCard({ block, doc, commands, t, onUpdate }: MediaBlockCardProps): ReactNode {
  const payload = parseBlockPayload<{
    url: string
    caption: string
    assetId?: string
    widthPct?: number
    align?: 'left' | 'center' | 'right'
  }>(block.text, { url: '', caption: '' })
  const [urlDraft, setUrlDraft] = useState(payload.url)
  const [tab, setTab] = useState<'link' | 'upload' | 'stock'>('link')
  const [stockQuery, setStockQuery] = useState('')
  const [uploading, setUploading] = useState(false)
  const [lightboxOpen, setLightboxOpen] = useState(false)
  const [liveWidthPct, setLiveWidthPct] = useState<number>(payload.widthPct ?? 100)
  const figRef = useRef<HTMLElement>(null)
  const portalRoot = typeof document === 'undefined' ? null : document.body
  const resolved = useResolvedDocAsset(payload.url, payload.assetId, commands)

  useEffect(() => {
    if (payload.widthPct !== undefined) setLiveWidthPct(payload.widthPct)
  }, [payload.widthPct])

  const align = payload.align ?? 'center'
  const commit = (patch: Partial<typeof payload>): void => {
    const merged = { ...payload, ...patch }
    if (!merged.assetId) delete merged.assetId
    onUpdate(JSON.stringify(merged))
  }

  const handleUpload = async (file: File): Promise<void> => {
    setUploading(true)
    try {
      const { dataUrl, base64 } = await readFileAsDataUrl(file)
      if (typeof commands.uploadDocAsset === 'function') {
        const uploaded = await commands.uploadDocAsset({
          docId: doc.id,
          name: file.name,
          mediaType: file.type || 'image/png',
          dataBase64: base64,
        })
        if (uploaded !== null) {
          commit({ url: uploaded.uri, caption: payload.caption || file.name, assetId: uploaded.id })
          return
        }
      }
      commit({ url: dataUrl, caption: payload.caption || file.name })
    } catch (err) {
      void err
    } finally {
      setUploading(false)
    }
  }

  const startResizeWidth = (e: React.PointerEvent): void => {
    e.preventDefault()
    e.stopPropagation()
    const parentW = figRef.current?.parentElement?.getBoundingClientRect().width ?? 680
    if (parentW <= 0) return
    const startX = e.clientX
    const originPct = liveWidthPct
    let latestPct = originPct
    const onMove = (ev: PointerEvent): void => {
      const deltaPct = ((ev.clientX - startX) / parentW) * 100
      latestPct = Math.max(25, Math.min(100, Math.round(originPct + deltaPct)))
      setLiveWidthPct(latestPct)
    }
    const onUp = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      commit({ widthPct: latestPct })
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  const stockMatches = useMemo(() => {
    const q = stockQuery.trim().toLowerCase()
    if (q === '') return STOCK_PHOTOS
    return STOCK_PHOTOS.filter(p => t(p.titleKey).toLowerCase().includes(q) || p.tags.includes(q))
  }, [stockQuery, t])

  const imgSrc = resolved.src || payload.url

  return (
    <div className={css.nbHoverHost} data-image-align={align}>
      {payload.url === '' ? (
        <div className={css.nbDropzoneCard}>
          <div className={css.nbDropzoneTabs} role="tablist">
            <button type="button" role="tab" aria-selected={tab === 'link'} className={css.nbModeBtn} data-on={tab === 'link' || undefined} onClick={() => { setTab('link') }}>{t('block.media.tabLink')}</button>
            <button type="button" role="tab" aria-selected={tab === 'upload'} className={css.nbModeBtn} data-on={tab === 'upload' || undefined} onClick={() => { setTab('upload') }}>{t('block.media.tabUpload')}</button>
            <button type="button" role="tab" aria-selected={tab === 'stock'} className={css.nbModeBtn} data-on={tab === 'stock' || undefined} onClick={() => { setTab('stock') }}>{t('block.media.tabStock')}</button>
          </div>
          {tab === 'link' && (
            <div className={css.nbDropzoneRow}>
              <ImageIcon size={16} className={css.dim} />
              <input
                type="url"
                className={css.nbInput}
                value={urlDraft}
                onChange={(e) => { setUrlDraft(e.target.value) }}
                placeholder={t('block.image.urlPh')}
                aria-label={t('block.image.urlPh')}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commit({ url: urlDraft.trim() }) } }}
              />
              <Button variant="primary" size="xs" onClick={() => { commit({ url: urlDraft.trim() }) }}>{t('block.apply')}</Button>
            </div>
          )}
          {tab === 'upload' && (
            <label
              className={css.nbDropzoneArea}
              onDragOver={(e) => { e.preventDefault() }}
              onDrop={(e) => {
                e.preventDefault()
                const file = e.dataTransfer.files[0]
                if (file) void handleUpload(file)
              }}
            >
              {uploading ? <Loader2 size={18} className={css.spin} /> : <Upload size={18} />}
              <span>{t('block.media.dropHint')}</span>
              <input
                type="file"
                accept="image/*"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  if (file) void handleUpload(file)
                }}
              />
            </label>
          )}
          {tab === 'stock' && (
            <div className={css.nbStockPane}>
              <div className={css.nbDropzoneRow}>
                <Search size={14} className={css.dim} />
                <input
                  type="text"
                  className={css.nbInput}
                  value={stockQuery}
                  placeholder={t('block.media.stockSearchPh')}
                  aria-label={t('block.media.stockSearchPh')}
                  onChange={(e) => { setStockQuery(e.target.value) }}
                />
              </div>
              <div className={css.nbStockGrid}>
                {stockMatches.map((photo) => {
                  const photoTitle = t(photo.titleKey)
                  return (
                    <button
                      key={photo.id}
                      type="button"
                      className={css.nbStockThumb}
                      onClick={() => { commit({ url: photo.url, caption: photoTitle }) }}
                    >
                      <img src={photo.url} alt={photoTitle} />
                      <span>{photoTitle}</span>
                    </button>
                  )
                })}
              </div>
            </div>
          )}
        </div>
      ) : (
        <figure
          ref={figRef}
          className={css.nbFigure}
          style={{
            width: `${liveWidthPct}%`,
            marginLeft: align === 'right' ? 'auto' : align === 'center' ? 'auto' : 0,
            marginRight: align === 'left' ? 'auto' : align === 'center' ? 'auto' : 0,
          }}
        >
          <div className={css.nbHoverToolbar} data-hover-toolbar="">
            <button type="button" className={css.nbHoverToolBtn} data-on={align === 'left' || undefined} aria-label={t('block.media.alignLeft')} onClick={() => { commit({ align: 'left' }) }}><AlignLeft size={13} /></button>
            <button type="button" className={css.nbHoverToolBtn} data-on={align === 'center' || undefined} aria-label={t('block.media.alignCenter')} onClick={() => { commit({ align: 'center' }) }}><AlignCenter size={13} /></button>
            <button type="button" className={css.nbHoverToolBtn} data-on={align === 'right' || undefined} aria-label={t('block.media.alignRight')} onClick={() => { commit({ align: 'right' }) }}><AlignRight size={13} /></button>
            <button type="button" className={css.nbHoverToolBtn} aria-label={t('block.clear')} onClick={() => { setUrlDraft(''); commit({ url: '', caption: '', assetId: '' }) }}><X size={13} /></button>
          </div>
          <div className={css.nbImgWrap} onClick={() => { if (imgSrc !== '') setLightboxOpen(true) }}>
            {resolved.loading ? (
              <div className={css.nbMediaLoading}><Loader2 size={16} className={css.spin} /><span>{t('loading')}</span></div>
            ) : (
              <img src={imgSrc} alt={payload.caption || t('block.image.alt')} className={css.nbImg} />
            )}
            <span className={css.nbImgZoom}><ZoomIn size={14} /></span>
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label={t('block.viewer.resizeWidth')}
              className={css.nbResizeHandleW}
              onClick={(e) => { e.stopPropagation() }}
              onPointerDown={startResizeWidth}
            />
          </div>
          <div className={css.nbCaptionRow}>
            <input
              type="text"
              className={css.nbCaptionInput}
              value={payload.caption}
              placeholder={t('block.captionPh')}
              aria-label={t('block.captionPh')}
              onChange={(e) => { commit({ caption: e.target.value }) }}
            />
          </div>
        </figure>
      )}
      {lightboxOpen && portalRoot !== null && createPortal(
        <div className={css.nbLightbox} role="dialog" aria-label={payload.caption || t('block.image.alt')} onClick={() => { setLightboxOpen(false) }}>
          <button type="button" className={css.nbLightboxClose} aria-label={t('close')} onClick={() => { setLightboxOpen(false) }}>
            <X size={20} />
          </button>
          <img src={imgSrc} alt={payload.caption || t('block.image.alt')} className={css.nbLightboxImg} onClick={(e) => { e.stopPropagation() }} />
          {payload.caption && <span className={css.nbLightboxCap}>{payload.caption}</span>}
        </div>,
        portalRoot,
      )}
    </div>
  )
}

function VideoBlockCard({ block, doc, commands, t, onUpdate }: MediaBlockCardProps): ReactNode {
  const payload = parseBlockPayload<{ url: string; caption: string; assetId?: string; displayMode?: LinkDisplayMode }>(
    block.text,
    { url: '', caption: '', displayMode: 'preview' },
  )
  const [urlDraft, setUrlDraft] = useState(payload.url)
  const [tab, setTab] = useState<'link' | 'upload'>('link')
  const resolved = useResolvedDocAsset(payload.url, payload.assetId, commands)
  const embed = parseVideoEmbed(resolved.src || payload.url)
  const displayMode: LinkDisplayMode = LINK_DISPLAY_MODES.includes(payload.displayMode as LinkDisplayMode)
    ? (payload.displayMode as LinkDisplayMode)
    : 'preview'

  const commit = (patch: Partial<typeof payload>): void => {
    const merged: Record<string, string | undefined> = {
      url: patch.url ?? payload.url,
      caption: patch.caption ?? payload.caption,
      ...(patch.assetId !== undefined ? (patch.assetId ? { assetId: patch.assetId } : {}) : payload.assetId ? { assetId: payload.assetId } : {}),
    }
    const nextMode = patch.displayMode ?? payload.displayMode
    if (nextMode !== undefined && nextMode !== 'preview') merged['displayMode'] = nextMode
    onUpdate(JSON.stringify(merged))
  }

  const handleVideoFile = (file: File): void => {
    void readFileAsDataUrl(file).then(async ({ dataUrl, base64 }) => {
      if (typeof commands.uploadDocAsset === 'function') {
        const uploaded = await commands.uploadDocAsset({
          docId: doc.id,
          name: file.name,
          mediaType: file.type || 'video/mp4',
          dataBase64: base64,
        })
        if (uploaded !== null) {
          commit({ url: uploaded.uri, caption: payload.caption || file.name, assetId: uploaded.id })
          return
        }
      }
      commit({ url: dataUrl, caption: payload.caption || file.name })
    })
  }

  return (
    <div className={css.nbHoverHost} data-link-mode={displayMode}>
      {embed === null ? (
        <div className={css.nbDropzoneCard}>
          <div className={css.nbDropzoneTabs} role="tablist">
            <button type="button" role="tab" aria-selected={tab === 'link'} className={css.nbModeBtn} data-on={tab === 'link' || undefined} onClick={() => { setTab('link') }}>{t('block.media.tabLink')}</button>
            <button type="button" role="tab" aria-selected={tab === 'upload'} className={css.nbModeBtn} data-on={tab === 'upload' || undefined} onClick={() => { setTab('upload') }}>{t('block.media.tabUpload')}</button>
          </div>
          {tab === 'link' ? (
            <div className={css.nbDropzoneRow}>
              <Film size={16} className={css.dim} />
              <input
                type="url"
                className={css.nbInput}
                value={urlDraft}
                onChange={(e) => { setUrlDraft(e.target.value) }}
                placeholder={t('block.video.urlPh')}
                aria-label={t('block.video.urlPh')}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commit({ url: urlDraft.trim() }) } }}
              />
              <Button variant="primary" size="xs" onClick={() => { commit({ url: urlDraft.trim() }) }}>{t('block.apply')}</Button>
            </div>
          ) : (
            <label className={css.nbDropzoneArea}>
              <Upload size={18} />
              <span>{t('block.media.dropHint')}</span>
              <input
                type="file"
                accept="video/*"
                style={{ display: 'none' }}
                onChange={(e) => { const file = e.target.files?.[0]; if (file) handleVideoFile(file) }}
              />
            </label>
          )}
        </div>
      ) : (
        <div className={css.nbFigure}>
          <div className={css.nbHoverToolbar} data-hover-toolbar="">
            {(['preview', 'mention', 'url'] as const).map(mode => (
              <button
                key={mode}
                type="button"
                className={css.nbModeBtn}
                data-on={displayMode === mode || undefined}
                onClick={() => { commit({ displayMode: mode }) }}
              >
                {t(`block.link.mode.${mode}`)}
              </button>
            ))}
            <button type="button" className={css.nbHoverToolBtn} aria-label={t('block.clear')} onClick={() => { setUrlDraft(''); commit({ url: '', caption: '', assetId: '' }) }}>
              <X size={13} />
            </button>
          </div>
          {displayMode === 'mention' ? (
            <div className={css.nbMentionMode}>
              <a href={payload.url} target="_blank" rel="noreferrer noopener" className={css.nbMentionPill}>
                <Film size={13} />
                <span>{payload.caption || domainOf(payload.url)}</span>
              </a>
            </div>
          ) : displayMode === 'url' ? (
            <div className={css.nbUrlMode}>
              <a href={payload.url} target="_blank" rel="noreferrer noopener" className={css.link}>{payload.url}</a>
            </div>
          ) : (
            <>
              {embed.kind === 'iframe' ? (
                <iframe
                  src={embed.src}
                  title={payload.caption || t('slash.video')}
                  className={css.nbVideoFrame}
                  allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                  allowFullScreen
                />
              ) : (
                <video src={embed.src} controls className={css.nbVideoEl} />
              )}
              <div className={css.nbCaptionRow}>
                <input
                  type="text"
                  className={css.nbCaptionInput}
                  value={payload.caption}
                  placeholder={t('block.captionPh')}
                  aria-label={t('block.captionPh')}
                  onChange={(e) => { commit({ caption: e.target.value }) }}
                />
              </div>
            </>
          )}
        </div>
      )}
    </div>
  )
}

function AudioBlockCard({ block, doc, commands, t, onUpdate }: MediaBlockCardProps): ReactNode {
  const payload = parseBlockPayload<{ url: string; title: string; assetId?: string; displayMode?: LinkDisplayMode }>(
    block.text,
    { url: '', title: '', displayMode: 'preview' },
  )
  const [urlDraft, setUrlDraft] = useState(payload.url)
  const [tab, setTab] = useState<'link' | 'upload'>('link')
  const resolved = useResolvedDocAsset(payload.url, payload.assetId, commands)
  const audioSrc = resolved.src || payload.url
  const embedAudio = useMemo(() => {
    const norm = normalizeEmbedUrl(payload.url)
    return norm !== null && (norm.provider === 'spotify' || norm.provider === 'soundcloud') ? norm : null
  }, [payload.url])
  const displayMode: LinkDisplayMode = LINK_DISPLAY_MODES.includes(payload.displayMode as LinkDisplayMode)
    ? (payload.displayMode as LinkDisplayMode)
    : 'preview'

  const commit = (patch: Partial<typeof payload>): void => {
    const merged: Record<string, string | undefined> = {
      url: patch.url ?? payload.url,
      title: patch.title ?? payload.title,
      ...(patch.assetId !== undefined ? (patch.assetId ? { assetId: patch.assetId } : {}) : payload.assetId ? { assetId: payload.assetId } : {}),
    }
    const nextMode = patch.displayMode ?? payload.displayMode
    if (nextMode !== undefined && nextMode !== 'preview') merged['displayMode'] = nextMode
    onUpdate(JSON.stringify(merged))
  }

  return (
    <div className={css.nbHoverHost} data-link-mode={displayMode}>
      {payload.url === '' ? (
        <div className={css.nbDropzoneCard}>
          <div className={css.nbDropzoneTabs} role="tablist">
            <button type="button" role="tab" aria-selected={tab === 'link'} className={css.nbModeBtn} data-on={tab === 'link' || undefined} onClick={() => { setTab('link') }}>{t('block.media.tabLink')}</button>
            <button type="button" role="tab" aria-selected={tab === 'upload'} className={css.nbModeBtn} data-on={tab === 'upload' || undefined} onClick={() => { setTab('upload') }}>{t('block.media.tabUpload')}</button>
          </div>
          {tab === 'link' ? (
            <div className={css.nbDropzoneRow}>
              <Music size={16} className={css.dim} />
              <input
                type="url"
                className={css.nbInput}
                value={urlDraft}
                onChange={(e) => { setUrlDraft(e.target.value) }}
                placeholder={t('block.audio.urlPh')}
                aria-label={t('block.audio.urlPh')}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commit({ url: urlDraft.trim() }) } }}
              />
              <Button variant="primary" size="xs" onClick={() => { commit({ url: urlDraft.trim() }) }}>{t('block.apply')}</Button>
            </div>
          ) : (
            <label className={css.nbDropzoneArea}>
              <Upload size={18} />
              <span>{t('block.media.dropHint')}</span>
              <input
                type="file"
                accept="audio/*"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  if (!file) return
                  void readFileAsDataUrl(file).then(async ({ dataUrl, base64 }) => {
                    if (typeof commands.uploadDocAsset === 'function') {
                      const uploaded = await commands.uploadDocAsset({
                        docId: doc.id,
                        name: file.name,
                        mediaType: file.type || 'audio/mpeg',
                        dataBase64: base64,
                      })
                      if (uploaded !== null) {
                        commit({ url: uploaded.uri, title: payload.title || file.name, assetId: uploaded.id })
                        return
                      }
                    }
                    commit({ url: dataUrl, title: payload.title || file.name })
                  })
                }}
              />
            </label>
          )}
        </div>
      ) : (
        <div className={css.nbAudioWrap}>
          <div className={css.nbHoverToolbar} data-hover-toolbar="">
            {(['preview', 'mention', 'url'] as const).map(mode => (
              <button key={mode} type="button" className={css.nbModeBtn} data-on={displayMode === mode || undefined} onClick={() => { commit({ displayMode: mode }) }}>
                {t(`block.link.mode.${mode}`)}
              </button>
            ))}
            <button type="button" className={css.nbHoverToolBtn} aria-label={t('block.clear')} onClick={() => { setUrlDraft(''); commit({ url: '', title: '', assetId: '' }) }}>
              <X size={13} />
            </button>
          </div>
          {displayMode === 'mention' ? (
            <div className={css.nbMentionMode}>
              <a href={payload.url} target="_blank" rel="noreferrer noopener" className={css.nbMentionPill}>
                <Music size={13} />
                <span>{payload.title || domainOf(payload.url)}</span>
              </a>
            </div>
          ) : displayMode === 'url' ? (
            <div className={css.nbUrlMode}>
              <a href={payload.url} target="_blank" rel="noreferrer noopener" className={css.link}>{payload.url}</a>
            </div>
          ) : embedAudio !== null ? (
            <iframe
              src={embedAudio.embedUrl}
              title={payload.title || t(providerLabelKey(embedAudio.provider))}
              className={css.nbAudioEmbedFrame}
              data-embed-provider={embedAudio.provider}
              allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture"
              loading="lazy"
            />
          ) : (
            <div className={css.nbCard}>
              <div className={css.nbAudioHead}>
                <Music size={15} />
                <input
                  type="text"
                  className={css.nbCaptionInput}
                  value={payload.title}
                  placeholder={t('block.audio.titlePh')}
                  aria-label={t('block.audio.titlePh')}
                  onChange={(e) => { commit({ title: e.target.value }) }}
                />
              </div>
              <audio controls src={audioSrc} className={css.nbAudioEl} />
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function FileBlockCard({
  block, doc, commands, t, onUpdate,
}: MediaBlockCardProps): ReactNode {
  const payload = parseBlockPayload<{
    name: string
    url: string
    size: string
    mime: string
    assetId?: string
    displayMode?: FileDisplayMode
    height?: number
    widthPct?: number
  }>(block.text, { name: '', url: '', size: '', mime: '', displayMode: 'card' })
  const [urlDraft, setUrlDraft] = useState(payload.url)
  const [tab, setTab] = useState<'link' | 'upload'>('link')
  const [uploading, setUploading] = useState(false)
  const resolved = useResolvedDocAsset(payload.url, payload.assetId, commands)
  const displayMode: FileDisplayMode = FILE_DISPLAY_MODES.includes(payload.displayMode as FileDisplayMode)
    ? (payload.displayMode as FileDisplayMode)
    : 'card'

  const save = (next: typeof payload): void => { onUpdate(JSON.stringify(next)) }

  const handleUpload = async (file: File): Promise<void> => {
    setUploading(true)
    try {
      const { dataUrl, base64 } = await readFileAsDataUrl(file)
      const size = formatBytes(file.size)
      const mime = file.type || file.name.split('.').pop()?.toUpperCase() || 'FILE'
      if (typeof commands.uploadDocAsset === 'function') {
        const uploaded = await commands.uploadDocAsset({
          docId: doc.id,
          name: file.name,
          mediaType: file.type || 'application/octet-stream',
          dataBase64: base64,
        })
        if (uploaded !== null) {
          save({
            name: file.name,
            url: uploaded.uri,
            assetId: uploaded.id,
            size,
            mime,
            displayMode,
          })
          return
        }
      }
      save({ name: file.name, url: dataUrl, size, mime, displayMode })
    } catch (err) {
      void err
    } finally {
      setUploading(false)
    }
  }

  const downloadHref = resolved.src || payload.url
  const preview = classifyFilePreview(payload.name, payload.mime)

  const modeToolbar = (
    <div className={css.nbModeSwitcher} role="group" aria-label={t('block.file.displayMode')}>
      {FILE_DISPLAY_MODES.map(mode => (
        <button
          key={mode}
          type="button"
          className={css.nbModeBtn}
          aria-pressed={displayMode === mode}
          data-on={displayMode === mode || undefined}
          onClick={() => { save({ ...payload, displayMode: mode }) }}
        >
          {t(`block.file.mode.${mode}`)}
        </button>
      ))}
      <IconButton
        icon={X}
        size="xs"
        label={t('block.clear')}
        onClick={() => { setUrlDraft(''); save({ name: '', url: '', size: '', mime: '', displayMode: 'card' }) }}
      />
    </div>
  )

  if (payload.url === '' && payload.name === '') {
    return (
      <div className={css.nbDropzoneCard}>
        <div className={css.nbDropzoneTabs} role="tablist">
          <button type="button" role="tab" aria-selected={tab === 'link'} className={css.nbModeBtn} data-on={tab === 'link' || undefined} onClick={() => { setTab('link') }}>{t('block.media.tabLink')}</button>
          <button type="button" role="tab" aria-selected={tab === 'upload'} className={css.nbModeBtn} data-on={tab === 'upload' || undefined} onClick={() => { setTab('upload') }}>{t('block.media.tabUpload')}</button>
        </div>
        {tab === 'link' ? (
          <div className={css.nbDropzoneRow}>
            <FileIcon size={16} className={css.dim} />
            <input
              type="url"
              className={css.nbInput}
              value={urlDraft}
              onChange={(e) => { setUrlDraft(e.target.value) }}
              placeholder={t('block.file.urlPh')}
              aria-label={t('block.file.urlPh')}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  const u = urlDraft.trim()
                  if (u !== '') save({ name: u.split('/').pop() || 'attachment', url: u, size: '', mime: 'LINK', displayMode: 'card' })
                }
              }}
            />
            <Button
              variant="primary"
              size="xs"
              onClick={() => {
                const u = urlDraft.trim()
                if (u === '') return
                const name = u.split('/').pop() || 'attachment'
                save({ name, url: u, size: '', mime: 'LINK', displayMode: 'card' })
              }}
            >
              {t('block.apply')}
            </Button>
          </div>
        ) : (
          <label
            className={css.nbDropzoneArea}
            onDragOver={(e) => { e.preventDefault() }}
            onDrop={(e) => {
              e.preventDefault()
              const file = e.dataTransfer.files[0]
              if (file) void handleUpload(file)
            }}
          >
            {uploading ? <Loader2 size={18} className={css.spin} /> : <Upload size={18} />}
            <span>{t('block.media.dropHint')}</span>
            <input
              type="file"
              style={{ display: 'none' }}
              onChange={(e) => {
                const file = e.target.files?.[0]
                if (file) void handleUpload(file)
              }}
            />
          </label>
        )}
      </div>
    )
  }

  return (
    <div className={css.nbHoverHost} data-file-mode={displayMode}>
      {displayMode !== 'embed' && (
        <div className={css.nbHoverToolbar} data-hover-toolbar="">
          {modeToolbar}
        </div>
      )}

      {displayMode === 'url' && (
        <div className={css.nbUrlMode}>
          <a href={downloadHref || '#'} download={payload.name} target="_blank" rel="noreferrer noopener" className={css.link}>
            <Link2 size={13} />
            <span>{payload.url || payload.name}</span>
          </a>
        </div>
      )}

      {displayMode === 'mention' && (
        <div className={css.nbMentionMode}>
          <a href={downloadHref || '#'} download={payload.name} target="_blank" rel="noreferrer noopener" className={css.nbMentionPill}>
            <FileTypeIcon path={payload.name || 'file'} size={14} />
            <span>{payload.name || t('slash.fileBlock')}</span>
            {payload.size && <span className={css.caption}>{payload.size}</span>}
          </a>
        </div>
      )}

      {displayMode === 'card' && (
        <div className={css.nbCard}>
          <div className={css.nbFileCard}>
            <FileTypeIcon path={payload.name || 'file'} size={20} />
            <div className={css.grow}>
              <div className={css.name}>{payload.name || t('slash.fileBlock')}</div>
              <div className={css.caption}>{[payload.mime, payload.size].filter(Boolean).join(' · ')}</div>
            </div>
            {downloadHref && (
              <a href={downloadHref} download={payload.name} target="_blank" rel="noreferrer noopener" className={css.nbFileLink}>
                <Download size={14} />{t('block.download')}
              </a>
            )}
          </div>
        </div>
      )}

      {displayMode === 'embed' && (
        resolved.loading ? (
          <div className={css.nbCard}>
            <div className={css.nbMediaLoading}><Loader2 size={16} className={css.spin} /><span>{t('loading')}</span></div>
          </div>
        ) : preview.kind === 'image' && downloadHref !== '' ? (
          <div className={css.nbCard}>
            <div className={css.nbHoverToolbar} data-hover-toolbar="">{modeToolbar}</div>
            <img src={downloadHref} alt={payload.name} className={css.nbImg} />
          </div>
        ) : preview.kind === 'video' && downloadHref !== '' ? (
          <div className={css.nbCard}>
            <div className={css.nbHoverToolbar} data-hover-toolbar="">{modeToolbar}</div>
            <video src={downloadHref} controls className={css.nbVideoEl} />
          </div>
        ) : preview.kind === 'audio' && downloadHref !== '' ? (
          <div className={css.nbCard}>
            <div className={css.nbHoverToolbar} data-hover-toolbar="">{modeToolbar}</div>
            <audio src={downloadHref} controls className={css.nbAudioEl} />
          </div>
        ) : (
          <EmbeddedDocumentViewer
            url={payload.url}
            resolvedUrl={downloadHref}
            name={payload.name || t('slash.fileBlock')}
            mime={payload.mime}
            {...(payload.height === undefined ? {} : { height: payload.height })}
            {...(payload.widthPct === undefined ? {} : { widthPct: payload.widthPct })}
            commands={commands}
            t={t}
            toolbarExtra={modeToolbar}
            onResize={(dims) => { save({ ...payload, ...dims }) }}
          />
        )
      )}
    </div>
  )
}

function BookmarkBlockCard({
  block, commands, t, onUpdate,
}: {
  readonly block: Block
  readonly commands: DocsController
  readonly t: DocsT
  readonly onUpdate: (nextText: string) => void
}): ReactNode {
  const payload = parseBlockPayload<{
    url: string
    title: string
    description: string
    image?: string
    favicon?: string
    siteName?: string
    displayMode?: LinkDisplayMode
  }>(block.text, { url: '', title: '', description: '', displayMode: 'bookmark' })

  const [editing, setEditing] = useState(payload.url === '')
  const [urlDraft, setUrlDraft] = useState(payload.url)
  const [unfurling, setUnfurling] = useState(false)
  const href = safeHref(payload.url)
  const displayMode: LinkDisplayMode = LINK_DISPLAY_MODES.includes(payload.displayMode as LinkDisplayMode)
    ? (payload.displayMode as LinkDisplayMode)
    : 'bookmark'

  const runUnfurl = async (rawUrl: string, mode: LinkDisplayMode): Promise<void> => {
    const targetHref = safeHref(rawUrl)
    if (targetHref === null || typeof commands.unfurlUrl !== 'function') return
    setUnfurling(true)
    try {
      const meta = await commands.unfurlUrl(targetHref)
      if (meta === null) return
      onUpdate(JSON.stringify({
        url: targetHref,
        title: meta.title || domainOf(targetHref),
        description: meta.description,
        ...(meta.image ? { image: meta.image } : {}),
        ...(meta.favicon ? { favicon: meta.favicon } : {}),
        ...(meta.siteName ? { siteName: meta.siteName } : {}),
        displayMode: mode,
      }))
    } finally {
      setUnfurling(false)
    }
  }

  const applyUrl = (): void => {
    const raw = urlDraft.trim()
    if (raw === '') return
    const normalized = safeHref(raw) ?? raw
    const unchanged = normalized === payload.url && payload.title.trim() !== ''
    onUpdate(JSON.stringify({
      ...payload,
      url: normalized,
      title: unchanged ? payload.title : domainOf(normalized),
      description: unchanged ? payload.description : '',
      displayMode,
    }))
    setEditing(false)
    void runUnfurl(normalized, displayMode)
  }

  if (editing || payload.url === '') {
    return (
      <div className={css.nbDropzoneCard}>
        <div className={css.nbDropzoneRow}>
          <Bookmark size={16} className={css.dim} />
          <input
            type="url"
            className={css.nbInput}
            value={urlDraft}
            onChange={(e) => { setUrlDraft(e.target.value) }}
            placeholder={t('block.bookmark.urlPh')}
            aria-label={t('block.bookmark.urlPh')}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); applyUrl() } }}
          />
          <Button variant="primary" size="xs" onClick={applyUrl}>{t('block.apply')}</Button>
          {payload.url !== '' && (
            <Button variant="ghost" size="xs" onClick={() => { setEditing(false) }}>{t('cancel')}</Button>
          )}
        </div>
      </div>
    )
  }

  const domain = payload.siteName || domainOf(payload.url)
  const titleText = payload.title || domainOf(payload.url)
  const faviconEl = payload.favicon
    ? <img src={payload.favicon} alt="" className={css.nbFavicon} />
    : <Globe size={12} />

  return (
    <div className={css.nbHoverHost} data-link-mode={displayMode}>
      <div className={css.nbHoverToolbar} data-hover-toolbar="" role="group" aria-label={t('block.link.displayMode')}>
        {LINK_DISPLAY_MODES.map(mode => (
          <button
            key={mode}
            type="button"
            className={css.nbModeBtn}
            aria-pressed={displayMode === mode}
            data-on={displayMode === mode || undefined}
            onClick={() => { onUpdate(JSON.stringify({ ...payload, displayMode: mode })) }}
          >
            {t(`block.link.mode.${mode}`)}
          </button>
        ))}
        {unfurling ? <Loader2 size={12} className={css.spin} /> : (
          <IconButton
            icon={RefreshCw}
            size="xs"
            label={t('block.bookmark.refresh')}
            onClick={() => { void runUnfurl(payload.url, displayMode) }}
          />
        )}
        <IconButton
          icon={Settings2}
          size="xs"
          label={t('block.configure')}
          onClick={() => {
            setUrlDraft(payload.url)
            setEditing(true)
          }}
        />
      </div>

      {displayMode === 'url' && (
        <div className={css.nbUrlMode}>
          <a href={href ?? payload.url} target="_blank" rel="noreferrer noopener" className={css.link}>
            <ExternalLink size={12} />
            <span>{payload.url}</span>
          </a>
        </div>
      )}

      {displayMode === 'mention' && (
        <div className={css.nbMentionMode}>
          <a href={href ?? payload.url} target="_blank" rel="noreferrer noopener" className={css.nbMentionPill}>
            {faviconEl}
            <span>{titleText}</span>
            <span className={css.caption}>{domain}</span>
          </a>
        </div>
      )}

      {displayMode === 'preview' && (
        <a href={href ?? payload.url} target="_blank" rel="noreferrer noopener" className={css.nbPreviewMinimalCard}>
          <span className={css.nbPreviewMinimalIcon}>{faviconEl}</span>
          <div className={css.nbBookmarkBody}>
            <div className={`${css.name} ${css.trunc}`}>{titleText}</div>
            {payload.description && <div className={`${css.caption} ${css.trunc}`}>{payload.description}</div>}
          </div>
          <span className={css.caption}>{domain}</span>
          <ExternalLink size={13} className={css.dim} />
        </a>
      )}

      {displayMode === 'bookmark' && (
        <div className={css.nbBookmark}>
          <a href={href ?? payload.url} target="_blank" rel="noreferrer noopener" className={css.nbBookmarkLinkFlush}>
            <div className={css.nbBookmarkBodyFlush}>
              <div className={css.name}>{titleText}</div>
              {payload.description && <div className={`${css.caption} ${css.nbBookmarkDesc}`}>{payload.description}</div>}
              <div className={css.nbBookmarkDomain}>{faviconEl}<span className={css.trunc}>{domain}</span></div>
            </div>
            {payload.image ? (
              <span className={css.nbBookmarkThumbFlush}>
                <img src={payload.image} alt="" />
              </span>
            ) : (
              <span className={css.nbBookmarkThumb}><Bookmark size={18} /></span>
            )}
          </a>
        </div>
      )}
    </div>
  )
}

/* ---------- Third-Party Embed Block (25+ providers + Generic HTTPS + Resize) ---------- */

function EmbedBlockCard({
  block, commands, t, onUpdate,
}: {
  readonly block: Block
  readonly commands: DocsController
  readonly t: DocsT
  readonly onUpdate: (nextText: string) => void
}): ReactNode {
  const payload = parseBlockPayload<{ url: string; caption?: string; height?: number; displayMode?: LinkDisplayMode }>(
    block.text,
    { url: '', caption: '', displayMode: 'preview' },
  )
  const [urlDraft, setUrlDraft] = useState(payload.url)
  const [editing, setEditing] = useState(payload.url === '')
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [liveHeight, setLiveHeight] = useState<number | undefined>(payload.height)
  const normalized = useMemo(() => normalizeEmbedUrl(payload.url), [payload.url])
  const resolvedPdfAsset = useResolvedDocAsset(
    normalized?.provider === 'pdf' ? normalized.embedUrl : '',
    undefined,
    commands,
  )
  const displayMode: LinkDisplayMode = LINK_DISPLAY_MODES.includes(payload.displayMode as LinkDisplayMode)
    ? (payload.displayMode as LinkDisplayMode)
    : 'preview'

  useEffect(() => { setLiveHeight(payload.height) }, [payload.height])

  const applyUrl = (): void => {
    const raw = urlDraft.trim()
    if (raw === '') return
    const check = normalizeEmbedUrl(raw)
    if (check === null) {
      setErrorMsg(t('block.embed.invalidUrl'))
      return
    }
    setErrorMsg(null)
    onUpdate(JSON.stringify({ ...payload, url: raw }))
    setEditing(false)
  }

  const startResizeHeight = (e: React.PointerEvent): void => {
    e.preventDefault()
    e.stopPropagation()
    const startY = e.clientY
    const originH = liveHeight ?? 360
    let latestH = originH
    const onMove = (ev: PointerEvent): void => {
      latestH = Math.max(200, Math.min(900, Math.round(originH + (ev.clientY - startY))))
      setLiveHeight(latestH)
    }
    const onUp = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      onUpdate(JSON.stringify({ ...payload, height: latestH }))
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  if (editing || normalized === null) {
    return (
      <div className={css.nbDropzoneCard}>
        <div className={css.nbDropzoneRow}>
          <Globe size={16} className={css.dim} />
          <input
            type="url"
            className={css.nbInput}
            value={urlDraft}
            onChange={(e) => { setUrlDraft(e.target.value); setErrorMsg(null) }}
            placeholder={t('block.embed.urlPh')}
            aria-label={t('block.embed.urlPh')}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); applyUrl() } }}
          />
          <Button variant="primary" size="xs" onClick={applyUrl}>{t('block.apply')}</Button>
          {payload.url !== '' && (
            <Button variant="ghost" size="xs" onClick={() => { setEditing(false); setErrorMsg(null) }}>{t('cancel')}</Button>
          )}
        </div>
        <div className={css.nbEmbedHint}>{t('block.embed.supportedHint')}</div>
        {errorMsg !== null && <p className={css.nbError} role="alert">{errorMsg}</p>}
      </div>
    )
  }

  const iframeSrc = normalized.provider === 'pdf' && normalized.embedUrl.startsWith('orsus://doc_asset/')
    ? resolvedPdfAsset.src
    : normalized.embedUrl
  const providerLabel = t(providerLabelKey(normalized.provider))

  if (displayMode === 'mention') {
    return (
      <div className={css.nbHoverHost} data-embed-provider={normalized.provider}>
        <div className={css.nbHoverToolbar} data-hover-toolbar="">
          {(['preview', 'mention', 'url'] as const).map(mode => (
            <button key={mode} type="button" className={css.nbModeBtn} data-on={displayMode === mode || undefined} onClick={() => { onUpdate(JSON.stringify({ ...payload, displayMode: mode })) }}>
              {t(`block.link.mode.${mode}`)}
            </button>
          ))}
        </div>
        <div className={css.nbMentionMode}>
          <a href={normalized.originalUrl} target="_blank" rel="noreferrer noopener" className={css.nbMentionPill}>
            <Globe size={13} />
            <span>{providerLabel}</span>
            <span className={css.caption}>{domainOf(normalized.originalUrl)}</span>
          </a>
        </div>
      </div>
    )
  }

  if (displayMode === 'url') {
    return (
      <div className={css.nbHoverHost} data-embed-provider={normalized.provider}>
        <div className={css.nbHoverToolbar} data-hover-toolbar="">
          {(['preview', 'mention', 'url'] as const).map(mode => (
            <button key={mode} type="button" className={css.nbModeBtn} data-on={displayMode === mode || undefined} onClick={() => { onUpdate(JSON.stringify({ ...payload, displayMode: mode })) }}>
              {t(`block.link.mode.${mode}`)}
            </button>
          ))}
        </div>
        <div className={css.nbUrlMode}>
          <a href={normalized.originalUrl} target="_blank" rel="noreferrer noopener" className={css.link}>{normalized.originalUrl}</a>
        </div>
      </div>
    )
  }

  return (
    <div className={`${css.nbEmbedCard} ${css.nbHoverHost}`} data-embed-provider={normalized.provider}>
      <div className={css.nbHoverToolbar} data-hover-toolbar="">
        {(['preview', 'mention', 'url'] as const).map(mode => (
          <button key={mode} type="button" className={css.nbModeBtn} data-on={displayMode === mode || undefined} onClick={() => { onUpdate(JSON.stringify({ ...payload, displayMode: mode })) }}>
            {t(`block.link.mode.${mode}`)}
          </button>
        ))}
        <a href={normalized.originalUrl} target="_blank" rel="noreferrer noopener" className={css.nbHoverToolBtn} title={t('block.embed.openOriginal')} aria-label={t('block.embed.openOriginal')}>
          <ExternalLink size={12} />
        </a>
        <IconButton icon={Settings2} size="xs" label={t('block.configure')} onClick={() => { setUrlDraft(payload.url); setEditing(true) }} />
        <IconButton icon={X} size="xs" label={t('block.clear')} onClick={() => { setUrlDraft(''); onUpdate(JSON.stringify({ url: '', caption: '' })) }} />
      </div>

      {normalized.renderMode === 'github-card' ? (
        <a href={normalized.originalUrl} target="_blank" rel="noreferrer noopener" className={css.nbGithubCard}>
          {normalized.githubMeta?.kind === 'pr' ? <GitPullRequest size={18} /> : <GitBranch size={18} />}
          <div className={css.grow}>
            <div className={css.row}>
              <Badge>{providerLabel}</Badge>
              {normalized.githubMeta?.kind === 'pr' && normalized.githubMeta.number !== undefined && (
                <Badge v="accent">{t('block.embed.githubPr', { number: normalized.githubMeta.number })}</Badge>
              )}
              {normalized.githubMeta?.kind === 'issue' && normalized.githubMeta.number !== undefined && (
                <Badge v="warning">{`#${normalized.githubMeta.number}`}</Badge>
              )}
            </div>
            <div className={css.name}>
              {normalized.githubMeta?.repo
                ? `${normalized.githubMeta.owner}/${normalized.githubMeta.repo}`
                : normalized.githubMeta?.gistId
                  ? `${normalized.githubMeta.owner} · ${normalized.githubMeta.gistId}`
                  : normalized.originalUrl}
            </div>
            {normalized.githubMeta?.detail && <div className={css.caption}>{normalized.githubMeta.detail}</div>}
          </div>
          <ExternalLink size={14} className={css.dim} />
        </a>
      ) : (
        <>
          <div
            className={css.nbEmbedFrameWrap}
            style={liveHeight !== undefined ? { height: liveHeight } : { aspectRatio: normalized.aspectRatio }}
          >
            {iframeSrc === '' ? (
              <div className={css.nbMediaLoading}><Loader2 size={16} className={css.spin} /><span>{t('loading')}</span></div>
            ) : (
              <iframe
                src={iframeSrc}
                title={payload.caption || providerLabel}
                className={css.nbEmbedIframe}
                sandbox={normalized.renderMode === 'pdf' ? undefined : 'allow-scripts allow-same-origin allow-popups allow-forms allow-presentation'}
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
                allowFullScreen
                loading="lazy"
              />
            )}
          </div>
          <div
            role="separator"
            aria-orientation="horizontal"
            aria-label={t('block.viewer.resizeHeight')}
            className={css.nbResizeHandleH}
            onPointerDown={startResizeHeight}
          />
        </>
      )}
    </div>
  )
}

/* ---------- Real KaTeX Block Equation ---------- */

function MathBlockCard({
  block, t, onUpdate,
}: {
  readonly block: Block
  readonly t: DocsT
  readonly onUpdate: (nextText: string) => void
}): ReactNode {
  const payload = parseBlockPayload<{ tex: string }>(block.text, { tex: 'E = mc^2' })
  const [editing, setEditing] = useState(payload.tex.trim() === '')
  const trimmed = payload.tex.trim()

  return (
    <div className={css.nbMath} data-katex-block="">
      <div className={css.nbMathDisplay} onClick={() => { setEditing(v => !v) }}>
        <Sigma size={15} className={css.dim} />
        <div className={css.nbMathFormula}>
          {trimmed === '' ? (
            <span className={css.dim}>{t('block.math.placeholder')}</span>
          ) : (
            renderTexToReact(trimmed, true)
          )}
        </div>
      </div>
      {editing && (
        <div className={css.nbMathEditor}>
          <textarea
            autoFocus
            rows={2}
            className={css.nbTextarea}
            value={payload.tex}
            placeholder={t('block.math.placeholder')}
            aria-label={t('slash.math')}
            onChange={(e) => { onUpdate(JSON.stringify({ tex: e.target.value })) }}
            onKeyDown={(e) => {
              if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) {
                e.preventDefault()
                setEditing(false)
              }
            }}
          />
          <Button variant="primary" size="xs" onClick={() => { setEditing(false) }}>{t('done')}</Button>
        </div>
      )}
    </div>
  )
}

/* ---------- Interactive Mermaid Diagram Block ---------- */

const DEFAULT_MERMAID = 'graph TD\n  A[Start] --> B[Design]\n  B --> C[Build]\n  C --> D[Ship]'

function MermaidBlockCard({
  block, lang, t, onUpdate,
}: {
  readonly block: Block
  readonly lang: string
  readonly t: DocsT
  readonly onUpdate: (nextText: string) => void
}): ReactNode {
  const payload = parseBlockPayload<{ code: string; mode?: 'preview' | 'code' | 'split' }>(
    block.text,
    { code: DEFAULT_MERMAID, mode: 'preview' },
  )
  const mode = payload.mode === 'code' || payload.mode === 'split' ? payload.mode : 'preview'
  const artifactLabels = useMemo(
    () => resolveIntelligentUiLabels(lang.startsWith('zh') ? intelligentUiZh : intelligentUiEn),
    [lang],
  )

  const save = (patch: Partial<typeof payload>): void => {
    onUpdate(JSON.stringify({ ...payload, ...patch }))
  }

  return (
    <div className={css.nbMermaidCard} data-mermaid-mode={mode}>
      <div className={css.nbCodeHead}>
        <GitBranch size={13} className={css.dim} />
        <span className={css.name}>{t('slash.mermaid')}</span>
        <span className={css.grow} />
        <div className={css.nbModeSwitcher} role="group" aria-label={t('slash.mermaid')}>
          {(['preview', 'code', 'split'] as const).map(m => (
            <button
              key={m}
              type="button"
              className={css.nbModeBtn}
              aria-pressed={mode === m}
              data-on={mode === m || undefined}
              onClick={() => { save({ mode: m }) }}
            >
              {t(`block.mermaid.${m}`)}
            </button>
          ))}
        </div>
      </div>
      <div className={mode === 'split' ? css.nbMermaidSplit : css.nbMermaidSingle}>
        {(mode === 'code' || mode === 'split') && (
          <textarea
            className={css.nbCodeEditor}
            aria-label={t('block.mermaid.codeLabel')}
            value={payload.code}
            rows={Math.max(5, payload.code.split('\n').length + 1)}
            spellCheck={false}
            onChange={(e) => { save({ code: e.target.value }) }}
          />
        )}
        {(mode === 'preview' || mode === 'split') && (
          <div className={css.nbMermaidPreview}>
            <IntelligentArtifactBlock
              kind="mermaid"
              code={payload.code}
              streaming={false}
              labels={artifactLabels}
              copyLabel={t('copy')}
              copiedLabel={t('copied')}
            />
          </div>
        )}
      </div>
    </div>
  )
}

/* ---------- Tabs, Resizable 2-5 Columns, Toggle Headings ---------- */

function TabsBlockCard({
  block, people, docs, t, onOpen, onOpenFile, onOpenTask, onUpdate,
}: {
  readonly block: Block
  readonly people: readonly Person[]
  readonly docs: readonly DocEntity[]
  readonly t: DocsT
  readonly onOpen: (id: string) => void
  readonly onOpenFile?: (id: string) => void
  readonly onOpenTask?: (id: string) => void
  readonly onUpdate: (nextText: string) => void
}): ReactNode {
  type TabItem = { readonly id: string; readonly title: string; readonly body: string }
  const payload = parseBlockPayload<{ active: number; tabs: TabItem[] }>(block.text, {
    active: 0,
    tabs: [
      { id: 't1', title: `${t('block.tabs.tab')} 1`, body: '' },
      { id: 't2', title: `${t('block.tabs.tab')} 2`, body: '' },
    ],
  })
  const tabs = payload.tabs.length > 0 ? payload.tabs : [{ id: 't1', title: `${t('block.tabs.tab')} 1`, body: '' }]
  const activeIdx = Math.min(Math.max(0, payload.active), tabs.length - 1)
  const activeTab = tabs[activeIdx] ?? { id: 't1', title: `${t('block.tabs.tab')} 1`, body: '' }

  const save = (nextTabs: TabItem[], nextActive = activeIdx): void => {
    onUpdate(JSON.stringify({ active: nextActive, tabs: nextTabs }))
  }

  return (
    <div className={css.nbTabs}>
      <div className={css.nbTabBar} role="tablist">
        {tabs.map((tab, idx) => (
          <div key={tab.id} className={css.nbTabItem} data-active={idx === activeIdx || undefined}>
            <input
              type="text"
              className={css.nbTabTitle}
              value={tab.title}
              aria-label={tab.title}
              onClick={() => { save(tabs, idx) }}
              onChange={(e) => { save(tabs.map((it, i) => i === idx ? { ...it, title: e.target.value } : it), idx) }}
            />
            {tabs.length > 1 && (
              <button
                type="button"
                className={css.nbTabDel}
                aria-label={t('block.tabs.remove')}
                onClick={() => { save(tabs.filter((_, i) => i !== idx), Math.max(0, activeIdx - 1)) }}
              >
                <X size={11} />
              </button>
            )}
          </div>
        ))}
        <button
          type="button"
          className={css.nbTabAdd}
          aria-label={t('block.tabs.add')}
          onClick={() => {
            const next = [...tabs, { id: `t${Date.now()}`, title: `${t('block.tabs.tab')} ${tabs.length + 1}`, body: '' }]
            save(next, next.length - 1)
          }}
        >
          <Plus size={13} />
        </button>
      </div>
      <NestedBlockEditor
        key={activeTab.id}
        value={activeTab.body}
        people={people}
        docs={docs}
        t={t}
        placeholder={t('block.tabs.bodyPh')}
        ariaLabel={t('block.tabs.bodyPh')}
        onOpen={onOpen}
        {...(onOpenFile === undefined ? {} : { onOpenFile })}
        {...(onOpenTask === undefined ? {} : { onOpenTask })}
        onChange={(nextMd) => { save(tabs.map((it, i) => i === activeIdx ? { ...it, body: nextMd } : it), activeIdx) }}
      />
    </div>
  )
}

function ColumnsBlockCard({
  block, people, docs, t, onOpen, onOpenFile, onOpenTask, onUpdate,
}: {
  readonly block: Block
  readonly people: readonly Person[]
  readonly docs: readonly DocEntity[]
  readonly t: DocsT
  readonly onOpen: (id: string) => void
  readonly onOpenFile?: (id: string) => void
  readonly onOpenTask?: (id: string) => void
  readonly onUpdate: (nextText: string) => void
}): ReactNode {
  const payload = parseBlockPayload<{ cols: string[]; widths?: number[] }>(block.text, { cols: ['', ''] })
  const cols = payload.cols.length >= MIN_COLUMNS ? payload.cols.slice(0, MAX_COLUMNS) : ['', '']
  const widths = normalizeColumnWidths(cols.length, payload.widths)
  const containerRef = useRef<HTMLDivElement>(null)
  const [dragWidths, setDragWidths] = useState<number[] | null>(null)
  const activeWidths = dragWidths ?? widths

  const save = (nextCols: string[], nextWidths?: number[]): void => {
    const normalized = nextWidths !== undefined ? normalizeColumnWidths(nextCols.length, nextWidths) : undefined
    onUpdate(JSON.stringify(normalized !== undefined ? { cols: nextCols, widths: normalized } : { cols: nextCols }))
  }

  const startResize = (dividerIndex: number, startX: number): void => {
    const containerWidth = containerRef.current?.getBoundingClientRect().width ?? 0
    if (containerWidth <= 0) return
    const originWidths = [...activeWidths]
    let latestWidths = originWidths

    const onMove = (ev: PointerEvent): void => {
      const deltaPct = ((ev.clientX - startX) / containerWidth) * 100
      const left = originWidths[dividerIndex] ?? 25
      const right = originWidths[dividerIndex + 1] ?? 25
      const sum = left + right
      const nextLeft = Math.min(sum - MIN_COLUMN_PCT, Math.max(MIN_COLUMN_PCT, left + deltaPct))
      const nextRight = sum - nextLeft
      const updated = [...originWidths]
      updated[dividerIndex] = Math.round(nextLeft * 10) / 10
      updated[dividerIndex + 1] = Math.round(nextRight * 10) / 10
      latestWidths = updated
      setDragWidths(updated)
    }

    const onUp = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      setDragWidths(null)
      save(cols, latestWidths)
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  const nudgeResize = (dividerIndex: number, deltaPct: number): void => {
    const updated = [...activeWidths]
    const left = updated[dividerIndex] ?? 25
    const right = updated[dividerIndex + 1] ?? 25
    const sum = left + right
    const nextLeft = Math.min(sum - MIN_COLUMN_PCT, Math.max(MIN_COLUMN_PCT, left + deltaPct))
    updated[dividerIndex] = Math.round(nextLeft * 10) / 10
    updated[dividerIndex + 1] = Math.round((sum - nextLeft) * 10) / 10
    save(cols, updated)
  }

  return (
    <div className={css.nbColsWrap} data-column-count={cols.length}>
      <div className={css.nbColsHead}>
        <Columns2 size={13} />
        <span className={css.caption}>{t('block.columns.count', { count: cols.length })}</span>
        <span className={css.grow} />
        {cols.length < MAX_COLUMNS && (
          <Button variant="ghost" size="xs" icon={<Plus size={14} />} onClick={() => { save([...cols, '']) }}>{t('block.columns.add')}</Button>
        )}
        {cols.length > MIN_COLUMNS && (
          <Button variant="ghost" size="xs" icon={<Trash2 size={14} />} onClick={() => { save(cols.slice(0, -1)) }}>{t('block.columns.remove')}</Button>
        )}
      </div>
      <div ref={containerRef} className={css.nbColsFlex}>
        {cols.map((colText, idx) => (
          <div key={idx} className={css.nbColSlot} style={{ flex: `0 0 calc(${activeWidths[idx] ?? (100 / cols.length)}% - ${(cols.length - 1) * 10 / cols.length}px)` }}>
            <div className={css.nbColInner}>
              <div className={css.nbColRich}>
                <NestedBlockEditor
                  value={colText}
                  people={people}
                  docs={docs}
                  t={t}
                  placeholder={t('block.columns.ph', { n: idx + 1 })}
                  ariaLabel={t('block.columns.ph', { n: idx + 1 })}
                  onOpen={onOpen}
                  {...(onOpenFile === undefined ? {} : { onOpenFile })}
                  {...(onOpenTask === undefined ? {} : { onOpenTask })}
                  onChange={(nextMd) => { save(cols.map((c, i) => i === idx ? nextMd : c), payload.widths) }}
                />
              </div>
            </div>
            {idx < cols.length - 1 && (
              <div
                role="separator"
                tabIndex={0}
                aria-orientation="vertical"
                aria-label={t('block.columns.resize')}
                className={css.nbColHandle}
                onPointerDown={(e) => { e.preventDefault(); startResize(idx, e.clientX) }}
                onDoubleClick={() => { save(cols) }}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowLeft') { e.preventDefault(); nudgeResize(idx, -4) }
                  else if (e.key === 'ArrowRight') { e.preventDefault(); nudgeResize(idx, 4) }
                }}
              />
            )}
          </div>
        ))}
      </div>
    </div>
  )
}

function ToggleHeadingCard({
  block, level, people, docs, t, onOpen, onOpenFile, onOpenTask, onUpdate, onConvert,
}: {
  readonly block: Block
  readonly level: 1 | 2 | 3
  readonly people: readonly Person[]
  readonly docs: readonly DocEntity[]
  readonly t: DocsT
  readonly onOpen: (id: string) => void
  readonly onOpenFile?: (id: string) => void
  readonly onOpenTask?: (id: string) => void
  readonly onUpdate: (nextText: string) => void
  readonly onConvert?: (nextBlock: Block) => void
}): ReactNode {
  const payload = parseBlockPayload<{ title: string; body: string; open: boolean }>(
    block.text,
    { title: '', body: '', open: true },
  )

  const save = (patch: Partial<typeof payload>): void => {
    onUpdate(JSON.stringify({ ...payload, ...patch }))
  }

  return (
    <div className={css.nbToggleH} data-level={level}>
      <div className={css.nbToggleHHead}>
        <button
          type="button"
          className={css.nbToggleBtn}
          aria-expanded={payload.open}
          aria-label={t('block.toggle.expand')}
          onClick={() => { save({ open: !payload.open }) }}
        >
          {payload.open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
        </button>
        <input
          type="text"
          className={css.nbToggleHInput}
          data-level={level}
          value={payload.title}
          placeholder={t(`slash.toggle_h${level}`)}
          aria-label={t(`slash.toggle_h${level}`)}
          onChange={(e) => { save({ title: e.target.value }) }}
        />
        {onConvert !== undefined && (
          <button
            type="button"
            className={css.nbToggleConvertBtn}
            title={t('block.toggle.turnIntoHeading')}
            aria-label={t('block.toggle.turnIntoHeading')}
            onClick={() => { onConvert({ id: block.id, type: `h${level}`, text: payload.title }) }}
          >
            {t('block.toggle.turnIntoHeading')}
          </button>
        )}
      </div>
      {payload.open && (
        <div className={css.nbRichToggleBodyWrap}>
          <NestedBlockEditor
            value={payload.body}
            people={people}
            docs={docs}
            t={t}
            placeholder={t('block.toggle.bodyPh')}
            ariaLabel={t('block.toggle.bodyPh')}
            onOpen={onOpen}
            {...(onOpenFile === undefined ? {} : { onOpenFile })}
            {...(onOpenTask === undefined ? {} : { onOpenTask })}
            onChange={(nextMd) => { save({ body: nextMd }) }}
          />
        </div>
      )}
    </div>
  )
}

/* ---------- Automation Button (multi-step batch actions incl. DB property edits) ---------- */

type ButtonStepAction = 'add_block' | 'add_db_row' | 'update_db_prop' | 'open_page' | 'insert_template'

interface ButtonStep {
  readonly action: ButtonStepAction
  readonly payload: string
  readonly targetId: string
  readonly propKey?: string
}

function ActionButtonCard({
  block, docs, commands, t, onOpen, onUpdate, onInsertAfter,
}: {
  readonly block: Block
  readonly docs: readonly DocEntity[]
  readonly commands: DocsController
  readonly t: DocsT
  readonly onOpen: (id: string) => void
  readonly onUpdate: (nextText: string) => void
  readonly onInsertAfter: (inserted: readonly Block[]) => void
}): ReactNode {
  const payload = parseBlockPayload<{
    label: string
    action?: ButtonStepAction
    payload?: string
    targetId?: string
    steps?: ButtonStep[]
  }>(block.text, {
    label: t('block.button.defaultLabel'),
    action: 'add_block',
    payload: '',
    targetId: '',
  })
  const steps: readonly ButtonStep[] = payload.steps !== undefined && payload.steps.length > 0
    ? payload.steps
    : [{
      action: payload.action ?? 'add_block',
      payload: payload.payload ?? '',
      targetId: payload.targetId ?? '',
    }]
  const [configuring, setConfiguring] = useState(false)
  const [ran, setRan] = useState(false)

  const liveDocs = docs.filter(d => d.trashed !== true)
  const dbDocs = liveDocs.filter(d => d.kind === 'db')
  const customTemplates = useMemo(() => getCustomTemplates(), [configuring])

  const saveSteps = (nextLabel: string, nextSteps: readonly ButtonStep[]): void => {
    const first = nextSteps[0] ?? { action: 'add_block' as const, payload: '', targetId: '' }
    onUpdate(JSON.stringify({
      label: nextLabel,
      action: first.action,
      payload: first.payload,
      targetId: first.targetId,
      steps: nextSteps,
    }))
  }

  const execute = async (): Promise<void> => {
    const insertedAll: Block[] = []
    for (const step of steps) {
      if (step.action === 'add_block') {
        insertedAll.push({ id: newBlockId(), type: 'todo', text: step.payload || t('block.button.newItem'), checked: false })
      } else if (step.action === 'add_db_row' && step.targetId !== '') {
        await commands.run('createDbRow', { docId: step.targetId, title: step.payload || t('block.button.newItem'), status: 'todo' })
      } else if (step.action === 'update_db_prop' && step.targetId !== '') {
        const targetDb = dbDocs.find(d => d.id === step.targetId)
        const propKey = step.propKey?.trim() || 'status'
        const propVal = step.payload.trim() || 'done'
        for (const row of targetDb?.db?.rows ?? []) {
          const patch = propKey === 'status' || propKey === 'risk' || propKey === 'owner' || propKey === 'date'
            ? { [propKey]: propVal }
            : { values: { [propKey]: propVal } }
          await commands.run('updateDbRow', { docId: step.targetId, rowId: row.id, patch })
        }
      } else if (step.action === 'open_page' && step.targetId !== '') {
        onOpen(step.targetId)
      } else if (step.action === 'insert_template') {
        const target = step.targetId || 'meeting'
        let markdown = ''
        if (BUILTIN_TEMPLATE_IDS.includes(target as BuiltinTemplateId)) {
          markdown = templateBody(target as BuiltinTemplateId, t)
        } else {
          const custom = customTemplates.find(tpl => tpl.id === target)
          markdown = custom?.body ?? ''
        }
        insertedAll.push(...parseBlocks(markdown).map(b => ({ ...b, id: newBlockId() })))
      }
    }
    if (insertedAll.length > 0) onInsertAfter(insertedAll)
    setRan(true)
    setTimeout(() => { setRan(false) }, 1600)
  }

  return (
    <div className={css.nbButtonWrap}>
      <div className={css.row}>
        <Button variant="secondary" size="sm" icon={<Play size={16} />} onClick={() => { void execute() }}>
          {payload.label || t('block.button.defaultLabel')}
        </Button>
        {steps.length > 1 && <Badge>{`${steps.length}`}</Badge>}
        {ran && <span className={css.caption}>{t('done')}</span>}
        <IconButton icon={Settings2} size="xs" label={t('block.configure')} onClick={() => { setConfiguring(v => !v) }} />
      </div>
      {configuring && (
        <div className={css.nbButtonConfig}>
          <input
            type="text"
            className={css.nbInput}
            value={payload.label}
            placeholder={t('block.button.labelPh')}
            aria-label={t('block.button.labelPh')}
            onChange={(e) => { saveSteps(e.target.value, steps) }}
          />
          {steps.map((step, idx) => (
            <div key={idx} className={css.nbButtonStepRow}>
              <select
                className={css.nbInput}
                value={step.action}
                aria-label={t('block.button.action')}
                onChange={(e) => {
                  const next = steps.map((s, i) => i === idx ? { ...s, action: e.target.value as ButtonStepAction } : s)
                  saveSteps(payload.label, next)
                }}
              >
                <option value="add_block">{t('block.button.actAddBlock')}</option>
                <option value="add_db_row">{t('block.button.actAddRow')}</option>
                <option value="update_db_prop">{t('block.button.actUpdateDbProp')}</option>
                <option value="open_page">{t('block.button.actOpenPage')}</option>
                <option value="insert_template">{t('block.button.actInsertTemplate')}</option>
              </select>
              {(step.action === 'add_block' || step.action === 'add_db_row' || step.action === 'update_db_prop') && (
                <input
                  type="text"
                  className={css.nbInput}
                  value={step.payload}
                  placeholder={step.action === 'update_db_prop' ? t('block.button.propValue') : t('block.button.payloadPh')}
                  onChange={(e) => {
                    const next = steps.map((s, i) => i === idx ? { ...s, payload: e.target.value } : s)
                    saveSteps(payload.label, next)
                  }}
                />
              )}
              {step.action === 'update_db_prop' && (
                <input
                  type="text"
                  className={css.nbInput}
                  value={step.propKey ?? 'status'}
                  placeholder={t('block.button.propTarget')}
                  aria-label={t('block.button.propTarget')}
                  onChange={(e) => {
                    const next = steps.map((s, i) => i === idx ? { ...s, propKey: e.target.value } : s)
                    saveSteps(payload.label, next)
                  }}
                />
              )}
              {(step.action === 'add_db_row' || step.action === 'update_db_prop' || step.action === 'open_page') && (
                <select
                  className={css.nbInput}
                  value={step.targetId}
                  onChange={(e) => {
                    const next = steps.map((s, i) => i === idx ? { ...s, targetId: e.target.value } : s)
                    saveSteps(payload.label, next)
                  }}
                >
                  <option value="">{t('block.selectTarget')}</option>
                  {(step.action === 'open_page' ? liveDocs : dbDocs).map(d => (
                    <option key={d.id} value={d.id}>{d.title}</option>
                  ))}
                </select>
              )}
              {step.action === 'insert_template' && (
                <select
                  className={css.nbInput}
                  value={step.targetId || 'meeting'}
                  aria-label={t('block.button.templateTarget')}
                  onChange={(e) => {
                    const next = steps.map((s, i) => i === idx ? { ...s, targetId: e.target.value } : s)
                    saveSteps(payload.label, next)
                  }}
                >
                  {BUILTIN_TEMPLATE_IDS.map(id => (
                    <option key={id} value={id}>{t(`starter.${id}`)}</option>
                  ))}
                  {customTemplates.map(tpl => (
                    <option key={tpl.id} value={tpl.id}>{tpl.title}</option>
                  ))}
                </select>
              )}
              {steps.length > 1 && (
                <IconButton
                  icon={Trash2}
                  size="xs"
                  label={t('block.button.removeStep')}
                  onClick={() => { saveSteps(payload.label, steps.filter((_, i) => i !== idx)) }}
                />
              )}
            </div>
          ))}
          <div>
            <Button
              variant="ghost"
              size="xs"
              icon={<Plus size={14} />}
              onClick={() => { saveSteps(payload.label, [...steps, { action: 'add_block', payload: '', targetId: '' }]) }}
            >
              {t('block.button.addStep')}
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}

/* ---------- Real Host-Backed AI Block (4 Presets, Streaming, Zero Mock!) ---------- */

function AiAssistCard({
  block, doc, blocks, lang, commands, t, onUpdate, onInsertAfter, onReplaceBlock,
}: {
  readonly block: Block
  readonly doc: DocEntity
  readonly blocks: readonly Block[]
  readonly lang: string
  readonly commands: DocsController
  readonly t: DocsT
  readonly onUpdate: (nextText: string) => void
  readonly onInsertAfter: (inserted: readonly Block[]) => void
  readonly onReplaceBlock?: (inserted: readonly Block[]) => void
}): ReactNode {
  const payload = parseBlockPayload<{ preset?: AiBlockPreset; prompt: string; output: string }>(
    block.text,
    { preset: 'summary', prompt: '', output: '' },
  )
  const preset: AiBlockPreset = AI_PRESETS.includes(payload.preset as AiBlockPreset)
    ? (payload.preset as AiBlockPreset)
    : 'custom'

  const [streaming, setStreaming] = useState(false)
  const [liveOutput, setLiveOutput] = useState('')
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  useEffect(() => () => { abortRef.current?.abort() }, [])

  const save = (patch: Partial<typeof payload>): void => {
    onUpdate(JSON.stringify({ preset, prompt: payload.prompt, output: payload.output, ...patch }))
  }

  const runAi = async (targetPreset: AiBlockPreset = preset): Promise<void> => {
    if (streaming) return
    setErrorMsg(null)
    setLiveOutput('')

    if (typeof commands.askAi !== 'function') {
      setErrorMsg(t('block.ai.unconfigured'))
      return
    }

    const controller = new AbortController()
    abortRef.current = controller
    setStreaming(true)

    try {
      const contextBlocks = blocks.filter(b => b.id !== block.id)
      const result = await commands.askAi({
        preset: targetPreset,
        prompt: payload.prompt.trim(),
        docId: doc.id,
        docTitle: doc.title,
        docBody: serializeBlocks(contextBlocks),
        lang,
        signal: controller.signal,
        onChunk: (accumulated) => {
          setLiveOutput(accumulated)
        },
      })
      if (controller.signal.aborted) return
      if (result.ok) {
        setLiveOutput('')
        save({ preset: targetPreset, output: result.text })
      } else if (result.reason === 'unconfigured') {
        setErrorMsg(t('block.ai.unconfigured'))
      } else if (result.reason === 'failed') {
        setErrorMsg(result.detail ? `${t('block.ai.failed')}: ${result.detail}` : t('block.ai.failed'))
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null
      setStreaming(false)
    }
  }

  const stopAi = (): void => {
    abortRef.current?.abort()
    abortRef.current = null
    setStreaming(false)
  }

  const displayedOutput = streaming ? liveOutput : payload.output

  return (
    <div className={css.nbAi} data-ai-preset={preset}>
      <div className={css.nbAiHead}>
        <Sparkles size={14} />
        <span className={css.name}>{t('slash.ai_block')}</span>
      </div>
      <div className={css.nbAiPresets} role="group" aria-label={t('block.ai.presets')}>
        {AI_PRESETS.map(item => (
          <button
            key={item}
            type="button"
            className={css.nbModeBtn}
            aria-pressed={preset === item}
            data-on={preset === item || undefined}
            disabled={streaming}
            onClick={() => { save({ preset: item }) }}
          >
            {t(`block.ai.preset.${item}`)}
          </button>
        ))}
      </div>
      <div className={css.nbAiRow}>
        <input
          type="text"
          className={css.nbInput}
          value={payload.prompt}
          disabled={streaming}
          placeholder={t(`block.ai.promptPh.${preset}`)}
          aria-label={t('block.ai.promptPh')}
          onChange={(e) => { save({ prompt: e.target.value }) }}
          onKeyDown={(e) => { if (e.key === 'Enter' && !streaming) { e.preventDefault(); void runAi() } }}
        />
        {streaming ? (
          <Button variant="secondary" size="xs" icon={<Square size={14} />} onClick={stopAi}>{t('block.ai.stop')}</Button>
        ) : (
          <Button variant="primary" size="xs" icon={<Sparkles size={14} />} onClick={() => { void runAi() }}>{t('block.ai.generate')}</Button>
        )}
      </div>

      {streaming && (
        <div className={css.nbAiStreaming} role="status" aria-busy="true">
          <Loader2 size={13} className={css.spin} />
          <span>{t('block.ai.generating')}</span>
        </div>
      )}

      {errorMsg !== null && (
        <div className={css.nbAiError} role="alert">
          <span>{errorMsg}</span>
        </div>
      )}

      {displayedOutput !== '' && (
        <div className={css.nbAiOut}>
          <div className={css.nbAiMarkdown}>
            <MarkdownText text={displayedOutput} streaming={streaming} labels={defaultIntelligentMarkdownLabels} variant="compact" />
          </div>
          {!streaming && (
            <div className={css.nbAiActions}>
              <Button
                variant="primary"
                size="xs"
                icon={<Check size={14} />}
                onClick={() => {
                  const inserted = parseBlocks(displayedOutput).map(b => ({ ...b, id: newBlockId() }))
                  if (inserted.length === 0) return
                  if (onReplaceBlock !== undefined) {
                    onReplaceBlock(inserted)
                  } else {
                    save({ output: '' })
                    onInsertAfter(inserted)
                  }
                }}
              >
                {t('block.ai.insert')}
              </Button>
              <Button variant="secondary" size="xs" icon={<RotateCcw size={14} />} onClick={() => { void runAi() }}>
                {t('block.ai.regenerate')}
              </Button>
              <Button variant="ghost" size="xs" icon={<Trash2 size={14} />} onClick={() => { setErrorMsg(null); save({ output: '' }) }}>
                {t('block.ai.discard')}
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

/* ---------- Main Special Block Router ---------- */

/**
 * Render any Notion special directive or rich basic block inside DocPage's BlockEditor.
 * @param props - block data, page context, docs, synced blocks, commands, and mutators.
 * @returns rendered interactive block component, or null if not handled.
 */
export function NotionSpecialBlock(props: NotionSpecialBlockProps): ReactNode {
  const {
    block, blocks, doc, docs, people, syncedBlocks = [], t, lang, now, commands,
    onOpen, onOpenFile, onOpenTask, onUpdateBlock, onUpdateBlockFields, onConvertBlock, onInsertAfter, onReplaceBlock,
  } = props
  const [search, setSearch] = useState('')
  const liveDocs = useMemo(() => docs.filter(d => d.trashed !== true), [docs])
  const dbDocs = useMemo(() => liveDocs.filter(d => d.kind === 'db'), [liveDocs])
  const update = (nextText: string): void => { onUpdateBlock(block.id, nextText) }
  const patchFields = (patch: Partial<Block>): void => {
    if (onUpdateBlockFields !== undefined) onUpdateBlockFields(block.id, patch)
    else if (patch.text !== undefined) onUpdateBlock(block.id, patch.text)
  }
  const insertAfter = (inserted: readonly Block[]): void => { onInsertAfter(block.id, inserted) }
  const replaceSelf = onReplaceBlock === undefined ? undefined : (inserted: readonly Block[]): void => { onReplaceBlock(block.id, inserted) }

  switch (block.type as string) {
    case 'rich_toggle':
    case 'toggle':
      return (
        <ToggleBlockCard
          block={block}
          people={people}
          docs={docs}
          t={t}
          onOpen={onOpen}
          {...(onOpenFile === undefined ? {} : { onOpenFile })}
          {...(onOpenTask === undefined ? {} : { onOpenTask })}
          onPatch={patchFields}
        />
      )

    case 'rich_code':
    case 'code':
      return <CodeBlockCard block={block} lang={lang} t={t} onPatch={patchFields} />

    case 'rich_callout':
    case 'callout':
      return (
        <CalloutBlockCard
          block={block}
          people={people}
          docs={docs}
          t={t}
          onOpen={onOpen}
          {...(onOpenFile === undefined ? {} : { onOpenFile })}
          {...(onOpenTask === undefined ? {} : { onOpenTask })}
          onPatch={patchFields}
        />
      )

    case 'subpage': {
      const payload = parseBlockPayload<{ pageId: string; title: string }>(block.text, { pageId: '', title: t('title.untitled') })
      const child = liveDocs.find(d => d.id === payload.pageId)
      const createChild = async (): Promise<void> => {
        const res = await commands.run('createDoc', { title: payload.title || t('title.untitled'), parent: doc.id, kind: 'page' })
        if (res.ok) {
          const newId = (res.value as { readonly id?: string } | null)?.id
          if (newId) {
            update(JSON.stringify({ pageId: newId, title: payload.title || t('title.untitled') }))
            onOpen(newId)
          }
        }
      }
      return (
        <button
          type="button"
          className={css.nbSubpage}
          onClick={() => {
            if (payload.pageId !== '') onOpen(payload.pageId)
            else void createChild()
          }}
        >
          {child ? docIcon(child, 16) : <FilePlus2 size={16} />}
          <span className={`${css.name} ${css.grow}`}>{child?.title ?? payload.title}</span>
          <ArrowRight size={14} className={css.dim} />
        </button>
      )
    }

    case 'page_link': {
      const payload = parseBlockPayload<{ pageId: string; title: string; displayMode?: 'card' | 'mention' }>(
        block.text,
        { pageId: '', title: '', displayMode: 'card' },
      )
      const target = liveDocs.find(d => d.id === payload.pageId)
      if (target) {
        const mode = payload.displayMode === 'mention' ? 'mention' : 'card'
        return (
          <div className={css.nbHoverHost} data-link-mode={mode}>
            <div className={css.nbHoverToolbar} data-hover-toolbar="">
              <button type="button" className={css.nbModeBtn} data-on={mode === 'card' || undefined} onClick={() => { update(JSON.stringify({ ...payload, displayMode: 'card' })) }}>{t('block.file.mode.card')}</button>
              <button type="button" className={css.nbModeBtn} data-on={mode === 'mention' || undefined} onClick={() => { update(JSON.stringify({ ...payload, displayMode: 'mention' })) }}>{t('block.link.mode.mention')}</button>
              <IconButton icon={X} size="xs" label={t('block.clear')} onClick={() => { update(JSON.stringify({ pageId: '', title: '' })) }} />
            </div>
            {mode === 'mention' ? (
              <div className={css.nbMentionMode}>
                <button type="button" className={css.nbMentionPill} onClick={() => { onOpen(target.id) }}>
                  {docIcon(target, 14)}
                  <span>{target.title}</span>
                </button>
              </div>
            ) : (
              <div className={css.nbSubpageRow}>
                <button type="button" className={css.nbSubpage} onClick={() => { onOpen(target.id) }}>
                  {docIcon(target, 16)}
                  <span className={`${css.name} ${css.grow}`}>{target.title}</span>
                  <ExternalLink size={13} className={css.dim} />
                </button>
              </div>
            )}
          </div>
        )
      }
      const q = search.trim().toLowerCase()
      const matches = liveDocs.filter(d => d.id !== doc.id && (q === '' || d.title.toLowerCase().includes(q))).slice(0, 8)
      return (
        <div className={css.nbPickerCard}>
          <div className={css.nbPickerHead}>
            <Link2 size={14} />
            <input
              type="text"
              className={css.nbInput}
              value={search}
              onChange={(e) => { setSearch(e.target.value) }}
              placeholder={t('block.pageLink.searchPh')}
              aria-label={t('block.pageLink.searchPh')}
            />
          </div>
          <div className={css.nbPickerList}>
            {matches.length === 0 ? (
              <span className={css.caption}>{t('picker.empty')}</span>
            ) : matches.map(item => (
              <button
                key={item.id}
                type="button"
                className={css.nbPickerItem}
                onClick={() => { update(JSON.stringify({ pageId: item.id, title: item.title })) }}
              >
                {docIcon(item, 14)}
                <span className={css.grow}>{item.title}</span>
              </button>
            ))}
          </div>
        </div>
      )
    }

    case 'image': return <ImageBlockCard block={block} doc={doc} commands={commands} t={t} onUpdate={update} />
    case 'video': return <VideoBlockCard block={block} doc={doc} commands={commands} t={t} onUpdate={update} />
    case 'audio': return <AudioBlockCard block={block} doc={doc} commands={commands} t={t} onUpdate={update} />
    case 'file': return <FileBlockCard block={block} doc={doc} commands={commands} t={t} onUpdate={update} />
    case 'bookmark': return <BookmarkBlockCard block={block} commands={commands} t={t} onUpdate={update} />
    case 'embed': return <EmbedBlockCard block={block} commands={commands} t={t} onUpdate={update} />
    case 'mermaid': return <MermaidBlockCard block={block} lang={lang} t={t} onUpdate={update} />

    case 'inline_db': {
      const payload = parseBlockPayload<{ dbId: string; viewKind: DbViewKind; viewConfig?: DbViewConfig }>(
        block.text,
        { dbId: '', viewKind: 'table' },
      )
      const targetDb = dbDocs.find(d => d.id === payload.dbId)
      if (!targetDb) {
        return (
          <div className={css.nbPickerCard}>
            <div className={css.row}>
              <Database size={16} />
              <span className={css.name}>{t('slash.inline_db')}</span>
              <span className={css.grow} />
              <Button
                variant="primary"
                size="xs"
                icon={<Plus size={14} />}
                onClick={() => {
                  void commands.run('createDoc', { title: `${doc.title} · ${t('starter.db')}`, parent: doc.id, kind: 'db' }).then((res) => {
                    if (res.ok) {
                      const id = (res.value as { readonly id?: string } | null)?.id
                      if (id) update(JSON.stringify({ dbId: id, viewKind: 'table' }))
                    }
                  })
                }}
              >
                {t('block.db.createInline')}
              </Button>
            </div>
          </div>
        )
      }
      return (
        <DatabaseSurface
          t={t}
          lang={lang}
          now={now}
          commands={commands}
          doc={targetDb}
          docs={docs}
          people={people}
          onOpenDoc={onOpen}
          embedded
          initialViewKind={payload.viewKind}
          {...(payload.viewConfig === undefined ? {} : { viewConfig: payload.viewConfig })}
          onViewKindChange={(nextKind) => { update(JSON.stringify({ ...payload, viewKind: nextKind })) }}
          onViewConfigChange={(nextConfig) => { update(JSON.stringify({ ...payload, viewConfig: nextConfig })) }}
        />
      )
    }

    case 'linked_db': {
      const payload = parseBlockPayload<{ dbId: string; viewKind: DbViewKind; viewConfig?: DbViewConfig }>(
        block.text,
        { dbId: '', viewKind: 'table' },
      )
      const sourceDb = dbDocs.find(d => d.id === payload.dbId)
      if (sourceDb) {
        return (
          <div className={css.nbLinkedDb}>
            <div className={css.nbLinkedBadge}>
              <Link2 size={12} />
              <span>{t('block.db.linkedLabel')}</span>
              <span className={css.grow} />
              <button
                type="button"
                className={css.nbTabDel}
                aria-label={t('block.clear')}
                onClick={() => { update(JSON.stringify({ dbId: '', viewKind: payload.viewKind })) }}
              >
                <X size={12} />
              </button>
            </div>
            <DatabaseSurface
              t={t}
              lang={lang}
              now={now}
              commands={commands}
              doc={sourceDb}
              docs={docs}
              people={people}
              onOpenDoc={onOpen}
              embedded
              initialViewKind={payload.viewKind}
              {...(payload.viewConfig === undefined ? {} : { viewConfig: payload.viewConfig })}
              onViewKindChange={(nextKind) => { update(JSON.stringify({ ...payload, viewKind: nextKind })) }}
              onViewConfigChange={(nextConfig) => { update(JSON.stringify({ ...payload, viewConfig: nextConfig })) }}
            />
          </div>
        )
      }
      const q = search.trim().toLowerCase()
      const matches = dbDocs.filter(d => q === '' || d.title.toLowerCase().includes(q))
      return (
        <div className={css.nbPickerCard}>
          <div className={css.nbPickerHead}>
            <Database size={14} />
            <input
              type="text"
              className={css.nbInput}
              value={search}
              onChange={(e) => { setSearch(e.target.value) }}
              placeholder={t('block.db.pickSourcePh')}
              aria-label={t('block.db.pickSourcePh')}
            />
          </div>
          <div className={css.nbPickerList}>
            {matches.length === 0 ? (
              <span className={css.caption}>{t('block.db.noSources')}</span>
            ) : matches.map(dbDoc => (
              <button
                key={dbDoc.id}
                type="button"
                className={css.nbPickerItem}
                onClick={() => { update(JSON.stringify({ dbId: dbDoc.id, viewKind: 'table' })) }}
              >
                {docIcon(dbDoc, 14)}
                <span className={css.grow}>{dbDoc.title}</span>
                <span className={css.caption}>{t('db.rowCount', { count: dbDoc.db?.rows.length ?? 0 })}</span>
              </button>
            ))}
          </div>
        </div>
      )
    }

    case 'toc': {
      const headings = blocks.flatMap((b) => {
        if (b.type === 'h1' || b.type === 'h2' || b.type === 'h3' || b.type === 'h4') {
          const level = Number(b.type.slice(1))
          return [{ id: b.id, level, title: b.text || t('title.untitled') }]
        }
        if (b.type === 'toggle_h1' || b.type === 'toggle_h2' || b.type === 'toggle_h3') {
          const level = Number(b.type.slice(-1))
          const p = parseBlockPayload<{ title: string }>(b.text, { title: '' })
          return [{ id: b.id, level, title: p.title || t('title.untitled') }]
        }
        return []
      })
      return (
        <nav className={css.nbToc} aria-label={t('slash.toc')}>
          <div className={css.nbTocHead}>{t('slash.toc')}</div>
          {headings.length === 0 ? (
            <span className={css.caption}>{t('outline.empty')}</span>
          ) : headings.map(h => (
            <button
              key={h.id}
              type="button"
              className={css.nbTocItem}
              style={{ paddingLeft: (h.level - 1) * 14 + 6 }}
              onClick={() => {
                document.querySelector(`[data-be-row][data-id="${h.id}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
              }}
            >
              {h.title}
            </button>
          ))}
        </nav>
      )
    }

    case 'math': return <MathBlockCard block={block} t={t} onUpdate={update} />

    case 'button':
      return (
        <ActionButtonCard
          block={block}
          docs={docs}
          commands={commands}
          t={t}
          onOpen={onOpen}
          onUpdate={update}
          onInsertAfter={insertAfter}
        />
      )

    case 'breadcrumbs': {
      const rows = flatten(buildTree(docs))
      const row = rows.find(r => r.node.doc.id === doc.id)
      const chain = row ? [...row.parents.map(p => p.doc), row.node.doc] : [doc]
      return (
        <nav className={css.nbCrumbs} aria-label={t('slash.breadcrumbs')}>
          {chain.map((item, idx) => (
            <span key={item.id} className={css.row}>
              {idx > 0 && <ChevronRight size={12} className={css.dim} />}
              <button
                type="button"
                className={css.nbCrumbBtn}
                disabled={item.id === doc.id}
                onClick={() => { onOpen(item.id) }}
              >
                {docIcon(item, 13)}
                <span>{item.title}</span>
              </button>
            </span>
          ))}
        </nav>
      )
    }

    case 'tabs':
      return (
        <TabsBlockCard
          block={block}
          people={people}
          docs={docs}
          t={t}
          onOpen={onOpen}
          {...(onOpenFile === undefined ? {} : { onOpenFile })}
          {...(onOpenTask === undefined ? {} : { onOpenTask })}
          onUpdate={update}
        />
      )

    case 'synced':
      return (
        <SyncedBlockCard
          block={block}
          doc={doc}
          docs={docs}
          people={people}
          syncedBlocks={syncedBlocks}
          commands={commands}
          t={t}
          onOpen={onOpen}
          {...(onOpenFile === undefined ? {} : { onOpenFile })}
          {...(onOpenTask === undefined ? {} : { onOpenTask })}
          onUpdate={update}
        />
      )

    case 'toggle_h1':
    case 'toggle_h2':
    case 'toggle_h3': {
      const level = Number(block.type.slice(-1)) as 1 | 2 | 3
      return (
        <ToggleHeadingCard
          block={block}
          level={level}
          people={people}
          docs={docs}
          t={t}
          onOpen={onOpen}
          {...(onOpenFile === undefined ? {} : { onOpenFile })}
          {...(onOpenTask === undefined ? {} : { onOpenTask })}
          onUpdate={update}
          {...(onConvertBlock === undefined ? {} : { onConvert: (next) => { onConvertBlock(block.id, next) } })}
        />
      )
    }

    case 'columns':
      return (
        <ColumnsBlockCard
          block={block}
          people={people}
          docs={docs}
          t={t}
          onOpen={onOpen}
          {...(onOpenFile === undefined ? {} : { onOpenFile })}
          {...(onOpenTask === undefined ? {} : { onOpenTask })}
          onUpdate={update}
        />
      )

    case 'ai_block':
      return (
        <AiAssistCard
          block={block}
          doc={doc}
          blocks={blocks}
          lang={lang}
          commands={commands}
          t={t}
          onUpdate={update}
          onInsertAfter={insertAfter}
          {...(replaceSelf === undefined ? {} : { onReplaceBlock: replaceSelf })}
        />
      )

    default: return null
  }
}

/** Small icon helper re-exported for subpage cards. */
export { FileText as DefaultPageIcon }
