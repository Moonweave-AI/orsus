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
  AlertOctagon, AlertTriangle, ArrowRight, Bookmark, Check, ChevronDown, ChevronRight, Code2, Columns2, Copy,
  Database, Download, ExternalLink, Eye, File as FileIcon, FilePlus2, FileText, Film, GitBranch, Globe,
  Image as ImageIcon, Info, Lightbulb, Link2, Loader2, Music, Pencil, Play, Plus, RefreshCw, RotateCcw,
  Settings2, Sigma, Sparkles, Square, Trash2, Upload, WrapText, X, ZoomIn,
} from 'lucide-react'
import {
  CodeBlock, FileTypeIcon, IntelligentArtifactBlock, MarkdownText, defaultIntelligentMarkdownLabels,
  intelligentUiEn, intelligentUiZh, lab, renderTexToReact, resolveIntelligentUiLabels, writeClipboard,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { AiBlockPreset } from './ai-runner.ts'
import { extractDocAssetId, type DocsController } from './controller.ts'
import { DatabaseSurface, type DbViewConfig } from './DatabaseSurface.tsx'
import { getCustomTemplates, templateBody, type BuiltinTemplateId } from './Dialogs.tsx'
import { normalizeEmbedUrl, type EmbedProviderId } from './embed-providers.ts'
import type { DocsKey, DocsT } from './locales.ts'
import { newBlockId, parseBlockPayload, parseBlocks, serializeBlocks, type Block } from './markdown.ts'
import { renderInline, RichMarkdownBody } from './Rich.tsx'
import { buildTree, docIcon, flatten } from './tree.ts'
import type { DbViewKind, DocAssetPayload, DocEntity, Person, SyncedBlockEntity } from './types.ts'
import css from './Docs.module.css'

const { Badge, Button, IconButton } = lab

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

/** Curated icon palette offered in Callout blocks. */
const CALLOUT_ICONS = ['💡', '📌', '⚠️', '🚨', 'ℹ️', '📝', '✅', '🔥', '🚀', '✨', '🎯', '💬'] as const

/** Display modes for the unified 4-mode Link / Bookmark switcher. */
export type LinkDisplayMode = 'url' | 'mention' | 'preview' | 'bookmark'

/** Display modes for the unified 4-mode File attachment switcher. */
export type FileDisplayMode = 'embed' | 'card' | 'mention' | 'url'

const LINK_DISPLAY_MODES: readonly LinkDisplayMode[] = ['url', 'mention', 'preview', 'bookmark']
const FILE_DISPLAY_MODES: readonly FileDisplayMode[] = ['embed', 'card', 'mention', 'url']
const AI_PRESETS: readonly AiBlockPreset[] = ['meeting_notes', 'summary', 'action_items', 'custom']
const BUILTIN_TEMPLATE_IDS: readonly BuiltinTemplateId[] = ['meeting', 'brief', 'runbook', 'decision', 'checklist']

const MIN_COLUMNS = 2
const MAX_COLUMNS = 5
const MIN_COLUMN_PCT = 12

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

function decodeDataUrlText(dataUrl: string): string | null {
  if (!dataUrl.startsWith('data:')) return null
  const comma = dataUrl.indexOf(',')
  if (comma < 0) return null
  const header = dataUrl.slice(5, comma).toLowerCase()
  const body = dataUrl.slice(comma + 1)
  try {
    if (header.includes(';base64')) {
      const binary = atob(body)
      const bytes = new Uint8Array(binary.length)
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
      return new TextDecoder('utf-8').decode(bytes)
    }
    return decodeURIComponent(body)
  } catch (err) {
    void err
    return null
  }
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
  const [editingBody, setEditingBody] = useState(false)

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
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); setEditingTitle(false); onPatch({ open: true }); setEditingBody(true) } }}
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
          {editingBody || body === '' ? (
            <textarea
              className={css.nbToggleHBody}
              rows={Math.max(2, body.split('\n').length)}
              value={body}
              placeholder={t('block.toggle.bodyPh')}
              aria-label={t('block.toggle.bodyPh')}
              autoFocus={editingBody}
              onChange={(e) => { onPatch({ body: e.target.value }) }}
              onBlur={() => { if (body.trim() !== '') setEditingBody(false) }}
            />
          ) : (
            <div
              className={css.nbRichNested}
              onClick={(e) => {
                if ((e.target as HTMLElement | null)?.closest('a, button, [data-entity-chip]') !== null) return
                setEditingBody(true)
              }}
            >
              <RichMarkdownBody
                text={body}
                people={people}
                docs={docs}
                onOpen={onOpen}
                {...(onOpenFile === undefined ? {} : { onOpenFile })}
                {...(onOpenTask === undefined ? {} : { onOpenTask })}
              />
            </div>
          )}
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
            v="ghost"
            size="xs"
            icon={mermaidPreview ? Code2 : Eye}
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
        <textarea
          className={css.nbCodeEditor}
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
  const [editing, setEditing] = useState(block.text === '')
  const [pickerOpen, setPickerOpen] = useState(false)

  return (
    <div className={css.nbCallout} data-callout-tone={tone}>
      <div className={css.nbCalloutIconWrap}>
        <button
          type="button"
          className={css.nbCalloutIconBtn}
          aria-label={t('block.callout.style')}
          aria-expanded={pickerOpen}
          onClick={() => { setPickerOpen(v => !v) }}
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
                  aria-label={t(`block.callout.tone.${toneKey}` as DocsKey)}
                  onClick={() => { onPatch({ tone: toneKey === 'note' ? undefined : toneKey }) }}
                >
                  {t(`block.callout.tone.${toneKey}` as DocsKey)}
                </button>
              ))}
            </div>
            <div className={css.nbCalloutIcons}>
              {CALLOUT_ICONS.map(glyph => (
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
        {editing || block.text === '' ? (
          <textarea
            className={css.nbCalloutInput}
            rows={Math.max(1, block.text.split('\n').length)}
            value={block.text}
            placeholder={t('block.callout.placeholder')}
            aria-label={t('block.callout.placeholder')}
            autoFocus={editing && block.text !== ''}
            onChange={(e) => { onPatch({ text: e.target.value }) }}
            onBlur={() => { if (block.text.trim() !== '') setEditing(false) }}
          />
        ) : (
          <div
            className={css.nbCalloutText}
            onClick={(e) => {
              if ((e.target as HTMLElement | null)?.closest('a, button, [data-entity-chip]') !== null) return
              setEditing(true)
            }}
          >
            {renderInline(block.text, people, docs, onOpen, onOpenFile, onOpenTask)}
          </div>
        )}
      </div>
    </div>
  )
}

/* ---------- Host-Persisted Cross-Page Synced Block ---------- */

function SyncedBlockCard({
  block, doc, syncedBlocks, commands, t, onUpdate,
}: {
  readonly block: Block
  readonly doc: DocEntity
  readonly syncedBlocks: readonly SyncedBlockEntity[]
  readonly commands: DocsController
  readonly t: DocsT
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
    if (typeof commands?.getSyncedBlock === 'function') {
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
    if (typeof commands?.upsertSyncedBlock !== 'function') return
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
            v="primary"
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
      <textarea
        className={css.nbTextarea}
        aria-label={t('block.synced.label')}
        value={liveText}
        placeholder={t('block.synced.placeholder')}
        rows={3}
        onChange={(e) => {
          const val = e.target.value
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
  const payload = parseBlockPayload<{ url: string; caption: string; assetId?: string }>(block.text, { url: '', caption: '' })
  const [urlDraft, setUrlDraft] = useState(payload.url)
  const [uploading, setUploading] = useState(false)
  const [lightboxOpen, setLightboxOpen] = useState(false)
  const portalRoot = typeof document === 'undefined' ? null : document.body
  const resolved = useResolvedDocAsset(payload.url, payload.assetId, commands)

  const commit = (url: string, caption = payload.caption, assetId?: string): void => {
    if (assetId !== undefined && assetId !== '') {
      onUpdate(JSON.stringify({ url, caption, assetId }))
    } else {
      onUpdate(JSON.stringify({ url, caption }))
    }
  }

  const handleUpload = async (file: File): Promise<void> => {
    setUploading(true)
    try {
      const { dataUrl, base64 } = await readFileAsDataUrl(file)
      if (typeof commands?.uploadDocAsset === 'function') {
        const uploaded = await commands.uploadDocAsset({
          docId: doc.id,
          name: file.name,
          mediaType: file.type || 'image/png',
          dataBase64: base64,
        })
        if (uploaded !== null) {
          commit(uploaded.uri, payload.caption || file.name, uploaded.id)
          return
        }
      }
      commit(dataUrl, payload.caption || file.name)
    } catch (err) {
      void err
    } finally {
      setUploading(false)
    }
  }

  const imgSrc = resolved.src || payload.url

  return (
    <div className={css.nbCard}>
      {payload.url === '' ? (
        <div className={css.nbMediaEmpty}>
          <ImageIcon size={18} />
          <input
            type="url"
            className={css.nbInput}
            value={urlDraft}
            onChange={(e) => { setUrlDraft(e.target.value) }}
            placeholder={t('block.image.urlPh')}
            aria-label={t('block.image.urlPh')}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commit(urlDraft.trim()) } }}
          />
          <Button v="primary" size="xs" onClick={() => { commit(urlDraft.trim()) }}>{t('block.apply')}</Button>
          <label className={css.nbUploadLbl}>
            {uploading ? <Loader2 size={13} className={css.spin} /> : <Upload size={13} />}
            <span>{t('block.upload')}</span>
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
        </div>
      ) : (
        <figure className={css.nbFigure}>
          <div className={css.nbImgWrap} onClick={() => { if (imgSrc !== '') setLightboxOpen(true) }}>
            {resolved.loading ? (
              <div className={css.nbMediaLoading}><Loader2 size={16} className={css.spin} /><span>{t('loading')}</span></div>
            ) : (
              <img src={imgSrc} alt={payload.caption || t('block.image.alt')} className={css.nbImg} />
            )}
            <span className={css.nbImgZoom}><ZoomIn size={14} /></span>
          </div>
          <div className={css.nbCaptionRow}>
            <input
              type="text"
              className={css.nbCaptionInput}
              value={payload.caption}
              placeholder={t('block.captionPh')}
              aria-label={t('block.captionPh')}
              onChange={(e) => { commit(payload.url, e.target.value, payload.assetId) }}
            />
            <IconButton icon={X} size="xs" label={t('block.clear')} onClick={() => { setUrlDraft(''); commit('', '') }} />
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
  const payload = parseBlockPayload<{ url: string; caption: string; assetId?: string }>(block.text, { url: '', caption: '' })
  const [urlDraft, setUrlDraft] = useState(payload.url)
  const resolved = useResolvedDocAsset(payload.url, payload.assetId, commands)
  const embed = parseVideoEmbed(resolved.src || payload.url)

  const commit = (url: string, caption = payload.caption, assetId?: string): void => {
    if (assetId !== undefined && assetId !== '') onUpdate(JSON.stringify({ url, caption, assetId }))
    else onUpdate(JSON.stringify({ url, caption }))
  }

  return (
    <div className={css.nbCard}>
      {embed === null ? (
        <div className={css.nbMediaEmpty}>
          <Film size={18} />
          <input
            type="url"
            className={css.nbInput}
            value={urlDraft}
            onChange={(e) => { setUrlDraft(e.target.value) }}
            placeholder={t('block.video.urlPh')}
            aria-label={t('block.video.urlPh')}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commit(urlDraft.trim()) } }}
          />
          <Button v="primary" size="xs" onClick={() => { commit(urlDraft.trim()) }}>{t('block.apply')}</Button>
          <label className={css.nbUploadLbl}>
            <Upload size={13} />
            <span>{t('block.upload')}</span>
            <input
              type="file"
              accept="video/*"
              style={{ display: 'none' }}
              onChange={(e) => {
                const file = e.target.files?.[0]
                if (!file) return
                void readFileAsDataUrl(file).then(async ({ dataUrl, base64 }) => {
                  if (typeof commands?.uploadDocAsset === 'function') {
                    const uploaded = await commands.uploadDocAsset({
                      docId: doc.id,
                      name: file.name,
                      mediaType: file.type || 'video/mp4',
                      dataBase64: base64,
                    })
                    if (uploaded !== null) {
                      commit(uploaded.uri, payload.caption || file.name, uploaded.id)
                      return
                    }
                  }
                  commit(dataUrl, payload.caption || file.name)
                })
              }}
            />
          </label>
        </div>
      ) : (
        <div className={css.nbFigure}>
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
              onChange={(e) => { commit(payload.url, e.target.value, payload.assetId) }}
            />
            <IconButton icon={X} size="xs" label={t('block.clear')} onClick={() => { setUrlDraft(''); commit('', '') }} />
          </div>
        </div>
      )}
    </div>
  )
}

function AudioBlockCard({ block, doc, commands, t, onUpdate }: MediaBlockCardProps): ReactNode {
  const payload = parseBlockPayload<{ url: string; title: string; assetId?: string }>(block.text, { url: '', title: '' })
  const [urlDraft, setUrlDraft] = useState(payload.url)
  const resolved = useResolvedDocAsset(payload.url, payload.assetId, commands)
  const audioSrc = resolved.src || payload.url

  const commit = (url: string, title = payload.title, assetId?: string): void => {
    if (assetId !== undefined && assetId !== '') onUpdate(JSON.stringify({ url, title, assetId }))
    else onUpdate(JSON.stringify({ url, title }))
  }

  return (
    <div className={css.nbCard}>
      {payload.url === '' ? (
        <div className={css.nbMediaEmpty}>
          <Music size={18} />
          <input
            type="url"
            className={css.nbInput}
            value={urlDraft}
            onChange={(e) => { setUrlDraft(e.target.value) }}
            placeholder={t('block.audio.urlPh')}
            aria-label={t('block.audio.urlPh')}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commit(urlDraft.trim()) } }}
          />
          <Button v="primary" size="xs" onClick={() => { commit(urlDraft.trim()) }}>{t('block.apply')}</Button>
          <label className={css.nbUploadLbl}>
            <Upload size={13} />
            <span>{t('block.upload')}</span>
            <input
              type="file"
              accept="audio/*"
              style={{ display: 'none' }}
              onChange={(e) => {
                const file = e.target.files?.[0]
                if (!file) return
                void readFileAsDataUrl(file).then(async ({ dataUrl, base64 }) => {
                  if (typeof commands?.uploadDocAsset === 'function') {
                    const uploaded = await commands.uploadDocAsset({
                      docId: doc.id,
                      name: file.name,
                      mediaType: file.type || 'audio/mpeg',
                      dataBase64: base64,
                    })
                    if (uploaded !== null) {
                      commit(uploaded.uri, payload.title || file.name, uploaded.id)
                      return
                    }
                  }
                  commit(dataUrl, payload.title || file.name)
                })
              }}
            />
          </label>
        </div>
      ) : (
        <div className={css.nbAudioWrap}>
          <div className={css.nbAudioHead}>
            <Music size={15} />
            <input
              type="text"
              className={css.nbCaptionInput}
              value={payload.title}
              placeholder={t('block.audio.titlePh')}
              aria-label={t('block.audio.titlePh')}
              onChange={(e) => { commit(payload.url, e.target.value, payload.assetId) }}
            />
            <IconButton icon={X} size="xs" label={t('block.clear')} onClick={() => { setUrlDraft(''); commit('', '') }} />
          </div>
          <audio controls src={audioSrc} className={css.nbAudioEl} />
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
  }>(block.text, { name: '', url: '', size: '', mime: '', displayMode: 'card' })
  const [urlDraft, setUrlDraft] = useState(payload.url)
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
      if (typeof commands?.uploadDocAsset === 'function') {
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
  const decodedText = useMemo(
    () => (preview.kind === 'markdown' || preview.kind === 'code') && downloadHref.startsWith('data:')
      ? decodeDataUrlText(downloadHref)
      : null,
    [preview.kind, downloadHref],
  )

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
          {t(`block.file.mode.${mode}` as DocsKey)}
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
      <div className={css.nbCard}>
        <div className={css.nbMediaEmpty}>
          <FileIcon size={18} />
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
            v="primary"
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
          <label className={css.nbUploadLbl}>
            {uploading ? <Loader2 size={13} className={css.spin} /> : <Upload size={13} />}
            <span>{t('block.upload')}</span>
            <input
              type="file"
              style={{ display: 'none' }}
              onChange={(e) => {
                const file = e.target.files?.[0]
                if (file) void handleUpload(file)
              }}
            />
          </label>
        </div>
      </div>
    )
  }

  return (
    <div className={css.nbCard} data-file-mode={displayMode}>
      <div className={css.nbSwitchHead}>
        <span className={css.nbSwitchMeta}>
          <FileTypeIcon path={payload.name || 'file'} size={14} />
          <span className={css.trunc}>{payload.name || t('slash.fileBlock')}</span>
        </span>
        {modeToolbar}
      </div>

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
      )}

      {displayMode === 'embed' && (
        <div className={css.nbFileEmbed}>
          {resolved.loading ? (
            <div className={css.nbMediaLoading}><Loader2 size={16} className={css.spin} /><span>{t('loading')}</span></div>
          ) : preview.kind === 'pdf' && downloadHref !== '' ? (
            <iframe src={downloadHref} title={payload.name || t('block.embed.provider.pdf')} className={css.nbPdfFrame} />
          ) : preview.kind === 'image' && downloadHref !== '' ? (
            <img src={downloadHref} alt={payload.name} className={css.nbImg} />
          ) : preview.kind === 'video' && downloadHref !== '' ? (
            <video src={downloadHref} controls className={css.nbVideoEl} />
          ) : preview.kind === 'audio' && downloadHref !== '' ? (
            <audio src={downloadHref} controls className={css.nbAudioEl} />
          ) : preview.kind === 'markdown' && decodedText !== null ? (
            <div className={css.nbFileDocPreview}>
              <MarkdownText text={decodedText} labels={defaultIntelligentMarkdownLabels} variant="compact" />
            </div>
          ) : preview.kind === 'code' && decodedText !== null ? (
            <div className={css.nbFileCodePreview}>
              <CodeBlock
                code={decodedText}
                lang={preview.codeLang === 'plaintext' ? undefined : preview.codeLang}
                showHeader={false}
                copyLabel={t('copy')}
                copiedLabel={t('copied')}
              />
            </div>
          ) : (
            <div className={css.nbFileCard}>
              <FileTypeIcon path={payload.name || 'file'} size={18} />
              <div className={css.grow}>
                <div className={css.name}>{payload.name || t('slash.fileBlock')}</div>
                <div className={css.caption}>{t('block.file.embedUnavailable')}</div>
              </div>
              {downloadHref && (
                <a href={downloadHref} download={payload.name} target="_blank" rel="noreferrer noopener" className={css.nbFileLink}>
                  <Download size={14} />{t('block.download')}
                </a>
              )}
            </div>
          )}
        </div>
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
  const [titleDraft, setTitleDraft] = useState(payload.title)
  const [descDraft, setDescDraft] = useState(payload.description)
  const [unfurling, setUnfurling] = useState(false)
  const href = safeHref(payload.url)
  const displayMode: LinkDisplayMode = LINK_DISPLAY_MODES.includes(payload.displayMode as LinkDisplayMode)
    ? (payload.displayMode as LinkDisplayMode)
    : 'bookmark'

  const runUnfurl = async (rawUrl: string, currentTitle: string, currentDesc: string, mode: LinkDisplayMode): Promise<void> => {
    const targetHref = safeHref(rawUrl)
    if (targetHref === null || typeof commands?.unfurlUrl !== 'function') return
    setUnfurling(true)
    try {
      const meta = await commands.unfurlUrl(targetHref)
      if (meta === null) return
      const nextTitle = currentTitle.trim() !== '' && currentTitle.trim() !== domainOf(rawUrl)
        ? currentTitle.trim()
        : (meta.title || domainOf(targetHref))
      const nextDesc = currentDesc.trim() !== '' ? currentDesc.trim() : meta.description
      onUpdate(JSON.stringify({
        url: targetHref,
        title: nextTitle,
        description: nextDesc,
        ...(meta.image ? { image: meta.image } : {}),
        ...(meta.favicon ? { favicon: meta.favicon } : {}),
        ...(meta.siteName ? { siteName: meta.siteName } : {}),
        displayMode: mode,
      }))
    } finally {
      setUnfurling(false)
    }
  }

  const applyForm = (): void => {
    const raw = urlDraft.trim()
    if (raw === '') return
    const normalized = safeHref(raw) ?? raw
    const nextTitle = titleDraft.trim() || domainOf(normalized)
    const nextDesc = descDraft.trim()
    onUpdate(JSON.stringify({
      ...payload,
      url: normalized,
      title: nextTitle,
      description: nextDesc,
      displayMode,
    }))
    setEditing(false)
    if (titleDraft.trim() === '' || descDraft.trim() === '') {
      void runUnfurl(normalized, titleDraft, descDraft, displayMode)
    }
  }

  if (editing || payload.url === '') {
    return (
      <div className={css.nbCard}>
        <div className={css.nbFormStack}>
          <input
            type="url"
            className={css.nbInput}
            value={urlDraft}
            onChange={(e) => { setUrlDraft(e.target.value) }}
            placeholder={t('block.bookmark.urlPh')}
            aria-label={t('block.bookmark.urlPh')}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); applyForm() } }}
          />
          <input
            type="text"
            className={css.nbInput}
            value={titleDraft}
            onChange={(e) => { setTitleDraft(e.target.value) }}
            placeholder={t('block.bookmark.titlePh')}
            aria-label={t('block.bookmark.titlePh')}
          />
          <input
            type="text"
            className={css.nbInput}
            value={descDraft}
            onChange={(e) => { setDescDraft(e.target.value) }}
            placeholder={t('block.bookmark.descPh')}
            aria-label={t('block.bookmark.descPh')}
          />
          <div className={css.row}>
            <Button v="primary" size="xs" onClick={applyForm}>{t('block.apply')}</Button>
            {payload.url !== '' && (
              <Button v="ghost" size="xs" onClick={() => { setEditing(false) }}>{t('cancel')}</Button>
            )}
          </div>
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
    <div className={css.nbLinkCardWrap} data-link-mode={displayMode}>
      <div className={css.nbLinkToolbar} role="group" aria-label={t('block.link.displayMode')}>
        {LINK_DISPLAY_MODES.map(mode => (
          <button
            key={mode}
            type="button"
            className={css.nbModeBtn}
            aria-pressed={displayMode === mode}
            data-on={displayMode === mode || undefined}
            onClick={() => { onUpdate(JSON.stringify({ ...payload, displayMode: mode })) }}
          >
            {t(`block.link.mode.${mode}` as DocsKey)}
          </button>
        ))}
        {unfurling ? <Loader2 size={12} className={css.spin} /> : (
          <IconButton
            icon={RefreshCw}
            size="xs"
            label={t('block.bookmark.refresh')}
            onClick={() => { void runUnfurl(payload.url, '', '', displayMode) }}
          />
        )}
        <IconButton
          icon={Settings2}
          size="xs"
          label={t('block.configure')}
          onClick={() => {
            setUrlDraft(payload.url)
            setTitleDraft(payload.title)
            setDescDraft(payload.description)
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
        <a href={href ?? payload.url} target="_blank" rel="noreferrer noopener" className={css.nbPreviewCard}>
          {payload.image && (
            <div className={css.nbPreviewCover}>
              <img src={payload.image} alt={titleText} className={css.nbPreviewImg} />
            </div>
          )}
          <div className={css.nbBookmarkBody}>
            <div className={css.nbBookmarkDomain}>{faviconEl}<span>{domain}</span></div>
            <div className={css.name}>{titleText}</div>
            {payload.description && <div className={css.caption}>{payload.description}</div>}
          </div>
        </a>
      )}

      {displayMode === 'bookmark' && (
        <div className={css.nbBookmark}>
          <a href={href ?? payload.url} target="_blank" rel="noreferrer noopener" className={css.nbBookmarkLink}>
            <div className={css.nbBookmarkBody}>
              <div className={css.name}>{titleText}</div>
              {payload.description && <div className={css.caption}>{payload.description}</div>}
              <div className={css.nbBookmarkDomain}>{faviconEl}<span>{domain}</span></div>
            </div>
            {payload.image ? (
              <span className={css.nbBookmarkThumbImg}>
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

/* ---------- Third-Party Embed Block (13 providers + Generic HTTPS) ---------- */

function EmbedBlockCard({
  block, commands, t, onUpdate,
}: {
  readonly block: Block
  readonly commands: DocsController
  readonly t: DocsT
  readonly onUpdate: (nextText: string) => void
}): ReactNode {
  const payload = parseBlockPayload<{ url: string; caption?: string; height?: number }>(block.text, { url: '', caption: '' })
  const [urlDraft, setUrlDraft] = useState(payload.url)
  const [editing, setEditing] = useState(payload.url === '')
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const normalized = useMemo(() => normalizeEmbedUrl(payload.url), [payload.url])
  const resolvedPdfAsset = useResolvedDocAsset(
    normalized?.provider === 'pdf' ? normalized.embedUrl : '',
    undefined,
    commands,
  )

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

  if (editing || normalized === null) {
    return (
      <div className={css.nbCard}>
        <div className={css.nbMediaEmpty}>
          <Globe size={18} />
          <input
            type="url"
            className={css.nbInput}
            value={urlDraft}
            onChange={(e) => { setUrlDraft(e.target.value); setErrorMsg(null) }}
            placeholder={t('block.embed.urlPh')}
            aria-label={t('block.embed.urlPh')}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); applyUrl() } }}
          />
          <Button v="primary" size="xs" onClick={applyUrl}>{t('block.apply')}</Button>
          {payload.url !== '' && (
            <Button v="ghost" size="xs" onClick={() => { setEditing(false); setErrorMsg(null) }}>{t('cancel')}</Button>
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

  return (
    <div className={css.nbEmbedCard} data-embed-provider={normalized.provider}>
      <div className={css.nbEmbedHead}>
        <Badge>{providerLabel}</Badge>
        <span className={`${css.caption} ${css.trunc} ${css.grow}`}>{domainOf(normalized.originalUrl)}</span>
        <a href={normalized.originalUrl} target="_blank" rel="noreferrer noopener" className={css.nbCodeToolBtn}>
          <ExternalLink size={12} />
          <span>{t('block.embed.openOriginal')}</span>
        </a>
        <IconButton icon={Settings2} size="xs" label={t('block.configure')} onClick={() => { setUrlDraft(payload.url); setEditing(true) }} />
        <IconButton icon={X} size="xs" label={t('block.clear')} onClick={() => { setUrlDraft(''); onUpdate(JSON.stringify({ url: '', caption: '' })) }} />
      </div>

      {normalized.renderMode === 'github-card' ? (
        <a href={normalized.originalUrl} target="_blank" rel="noreferrer noopener" className={css.nbGithubCard}>
          <GitBranch size={18} />
          <div className={css.grow}>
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
        <div
          className={css.nbEmbedFrameWrap}
          style={payload.height !== undefined ? { height: payload.height } : { aspectRatio: normalized.aspectRatio }}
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
          <Button v="primary" size="xs" onClick={() => { setEditing(false) }}>{t('done')}</Button>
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
              {t(`block.mermaid.${m}` as DocsKey)}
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
  const [editingBody, setEditingBody] = useState(activeTab.body === '')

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
              onClick={() => { save(tabs, idx); setEditingBody((tabs[idx]?.body ?? '') === '') }}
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
            setEditingBody(true)
          }}
        >
          <Plus size={13} />
        </button>
        <span className={css.grow} />
        <button
          type="button"
          className={css.nbCodeToolBtn}
          onClick={() => { setEditingBody(v => !v) }}
        >
          {editingBody ? <Eye size={12} /> : <Pencil size={12} />}
          <span>{editingBody ? t('block.mermaid.preview') : t('block.code.edit')}</span>
        </button>
      </div>
      {editingBody || activeTab.body === '' ? (
        <textarea
          className={css.nbTextarea}
          value={activeTab.body}
          rows={3}
          placeholder={t('block.tabs.bodyPh')}
          aria-label={t('block.tabs.bodyPh')}
          onChange={(e) => { save(tabs.map((it, i) => i === activeIdx ? { ...it, body: e.target.value } : it), activeIdx) }}
        />
      ) : (
        <div
          className={css.nbRichNested}
          onClick={(e) => {
            if ((e.target as HTMLElement | null)?.closest('a, button, [data-entity-chip]') !== null) return
            setEditingBody(true)
          }}
        >
          <RichMarkdownBody
            text={activeTab.body}
            people={people}
            docs={docs}
            onOpen={onOpen}
            {...(onOpenFile === undefined ? {} : { onOpenFile })}
            {...(onOpenTask === undefined ? {} : { onOpenTask })}
          />
        </div>
      )}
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
  const [editingIdx, setEditingIdx] = useState<number | null>(null)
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
          <Button v="ghost" size="xs" icon={Plus} onClick={() => { save([...cols, '']) }}>{t('block.columns.add')}</Button>
        )}
        {cols.length > MIN_COLUMNS && (
          <Button v="ghost" size="xs" icon={Trash2} onClick={() => { save(cols.slice(0, -1)) }}>{t('block.columns.remove')}</Button>
        )}
      </div>
      <div ref={containerRef} className={css.nbColsFlex}>
        {cols.map((colText, idx) => (
          <div key={idx} className={css.nbColSlot} style={{ flex: `0 0 calc(${activeWidths[idx] ?? (100 / cols.length)}% - ${(cols.length - 1) * 10 / cols.length}px)` }}>
            <div className={css.nbColInner}>
              {editingIdx === idx || colText.trim() === '' ? (
                <textarea
                  className={css.nbColBox}
                  rows={4}
                  value={colText}
                  autoFocus={editingIdx === idx}
                  placeholder={t('block.columns.ph', { n: idx + 1 })}
                  aria-label={t('block.columns.ph', { n: idx + 1 })}
                  onChange={(e) => { save(cols.map((c, i) => i === idx ? e.target.value : c), payload.widths) }}
                  onBlur={() => { if (colText.trim() !== '') setEditingIdx(null) }}
                />
              ) : (
                <div
                  className={css.nbColRich}
                  onClick={(e) => {
                    if ((e.target as HTMLElement | null)?.closest('a, button, [data-entity-chip]') !== null) return
                    setEditingIdx(idx)
                  }}
                >
                  <RichMarkdownBody
                    text={colText}
                    people={people}
                    docs={docs}
                    onOpen={onOpen}
                    {...(onOpenFile === undefined ? {} : { onOpenFile })}
                    {...(onOpenTask === undefined ? {} : { onOpenTask })}
                  />
                </div>
              )}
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
  const [editingBody, setEditingBody] = useState(payload.body === '')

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
        editingBody || payload.body === '' ? (
          <textarea
            className={css.nbToggleHBody}
            rows={Math.max(2, payload.body.split('\n').length)}
            value={payload.body}
            placeholder={t('block.toggle.bodyPh')}
            aria-label={t('block.toggle.bodyPh')}
            onChange={(e) => { save({ body: e.target.value }) }}
            onBlur={() => { if (payload.body.trim() !== '') setEditingBody(false) }}
          />
        ) : (
          <div
            className={css.nbRichNested}
            onClick={(e) => {
              if ((e.target as HTMLElement | null)?.closest('a, button, [data-entity-chip]') !== null) return
              setEditingBody(true)
            }}
          >
            <RichMarkdownBody
              text={payload.body}
              people={people}
              docs={docs}
              onOpen={onOpen}
              {...(onOpenFile === undefined ? {} : { onOpenFile })}
              {...(onOpenTask === undefined ? {} : { onOpenTask })}
            />
          </div>
        )
      )}
    </div>
  )
}

/* ---------- Automation Button (add_block / add_db_row / open_page / insert_template) ---------- */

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
    action: 'add_block' | 'add_db_row' | 'open_page' | 'insert_template'
    payload: string
    targetId: string
  }>(block.text, {
    label: t('block.button.defaultLabel'),
    action: 'add_block',
    payload: '',
    targetId: '',
  })
  const [configuring, setConfiguring] = useState(false)
  const [ran, setRan] = useState(false)

  const liveDocs = docs.filter(d => d.trashed !== true)
  const dbDocs = liveDocs.filter(d => d.kind === 'db')
  const customTemplates = useMemo(() => getCustomTemplates(), [configuring])

  const execute = async (): Promise<void> => {
    if (payload.action === 'add_block') {
      onInsertAfter([{ id: newBlockId(), type: 'todo', text: payload.payload || t('block.button.newItem'), checked: false }])
    } else if (payload.action === 'add_db_row' && payload.targetId !== '') {
      await commands.run('createDbRow', { docId: payload.targetId, title: payload.payload || t('block.button.newItem'), status: 'todo' })
    } else if (payload.action === 'open_page' && payload.targetId !== '') {
      onOpen(payload.targetId)
    } else if (payload.action === 'insert_template') {
      const target = payload.targetId || 'meeting'
      let markdown = ''
      if (BUILTIN_TEMPLATE_IDS.includes(target as BuiltinTemplateId)) {
        markdown = templateBody(target as BuiltinTemplateId, t)
      } else {
        const custom = customTemplates.find(tpl => tpl.id === target)
        markdown = custom?.body ?? ''
      }
      const parsed = parseBlocks(markdown).map(b => ({ ...b, id: newBlockId() }))
      if (parsed.length > 0) onInsertAfter(parsed)
    }
    setRan(true)
    setTimeout(() => { setRan(false) }, 1600)
  }

  return (
    <div className={css.nbButtonWrap}>
      <div className={css.row}>
        <Button v="secondary" size="sm" icon={Play} onClick={() => { void execute() }}>
          {payload.label || t('block.button.defaultLabel')}
        </Button>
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
            onChange={(e) => { onUpdate(JSON.stringify({ ...payload, label: e.target.value })) }}
          />
          <select
            className={css.nbInput}
            value={payload.action}
            aria-label={t('block.button.action')}
            onChange={(e) => { onUpdate(JSON.stringify({ ...payload, action: e.target.value as typeof payload.action })) }}
          >
            <option value="add_block">{t('block.button.actAddBlock')}</option>
            <option value="add_db_row">{t('block.button.actAddRow')}</option>
            <option value="open_page">{t('block.button.actOpenPage')}</option>
            <option value="insert_template">{t('block.button.actInsertTemplate')}</option>
          </select>
          {(payload.action === 'add_block' || payload.action === 'add_db_row') && (
            <input
              type="text"
              className={css.nbInput}
              value={payload.payload}
              placeholder={t('block.button.payloadPh')}
              onChange={(e) => { onUpdate(JSON.stringify({ ...payload, payload: e.target.value })) }}
            />
          )}
          {(payload.action === 'add_db_row' || payload.action === 'open_page') && (
            <select
              className={css.nbInput}
              value={payload.targetId}
              onChange={(e) => { onUpdate(JSON.stringify({ ...payload, targetId: e.target.value })) }}
            >
              <option value="">{t('block.selectTarget')}</option>
              {(payload.action === 'add_db_row' ? dbDocs : liveDocs).map(d => (
                <option key={d.id} value={d.id}>{d.title}</option>
              ))}
            </select>
          )}
          {payload.action === 'insert_template' && (
            <select
              className={css.nbInput}
              value={payload.targetId || 'meeting'}
              aria-label={t('block.button.templateTarget')}
              onChange={(e) => { onUpdate(JSON.stringify({ ...payload, targetId: e.target.value })) }}
            >
              {BUILTIN_TEMPLATE_IDS.map(id => (
                <option key={id} value={id}>{t(`starter.${id}` as DocsKey)}</option>
              ))}
              {customTemplates.map(tpl => (
                <option key={tpl.id} value={tpl.id}>{tpl.title}</option>
              ))}
            </select>
          )}
        </div>
      )}
    </div>
  )
}

/* ---------- Real Host-Backed AI Block (4 Presets, Streaming, Zero Mock!) ---------- */

function AiAssistCard({
  block, doc, blocks, lang, commands, t, onUpdate, onInsertAfter,
}: {
  readonly block: Block
  readonly doc: DocEntity
  readonly blocks: readonly Block[]
  readonly lang: string
  readonly commands: DocsController
  readonly t: DocsT
  readonly onUpdate: (nextText: string) => void
  readonly onInsertAfter: (inserted: readonly Block[]) => void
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

    if (typeof commands?.askAi !== 'function') {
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
            {t(`block.ai.preset.${item}` as DocsKey)}
          </button>
        ))}
      </div>
      <div className={css.nbAiRow}>
        <input
          type="text"
          className={css.nbInput}
          value={payload.prompt}
          disabled={streaming}
          placeholder={t(`block.ai.promptPh.${preset}` as DocsKey)}
          aria-label={t('block.ai.promptPh')}
          onChange={(e) => { save({ prompt: e.target.value }) }}
          onKeyDown={(e) => { if (e.key === 'Enter' && !streaming) { e.preventDefault(); void runAi() } }}
        />
        {streaming ? (
          <Button v="secondary" size="xs" icon={Square} onClick={stopAi}>{t('block.ai.stop')}</Button>
        ) : (
          <Button v="primary" size="xs" icon={Sparkles} onClick={() => { void runAi() }}>{t('block.ai.generate')}</Button>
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
                v="primary"
                size="xs"
                icon={Check}
                onClick={() => {
                  const inserted = parseBlocks(displayedOutput).map(b => ({ ...b, id: newBlockId() }))
                  if (inserted.length > 0) onInsertAfter(inserted)
                }}
              >
                {t('block.ai.insert')}
              </Button>
              <Button v="secondary" size="xs" icon={RotateCcw} onClick={() => { void runAi() }}>
                {t('block.ai.regenerate')}
              </Button>
              <Button v="ghost" size="xs" icon={Trash2} onClick={() => { setErrorMsg(null); save({ output: '' }) }}>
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
    onOpen, onOpenFile, onOpenTask, onUpdateBlock, onUpdateBlockFields, onConvertBlock, onInsertAfter,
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
      const payload = parseBlockPayload<{ pageId: string; title: string }>(block.text, { pageId: '', title: '' })
      const target = liveDocs.find(d => d.id === payload.pageId)
      if (target) {
        return (
          <div className={css.nbSubpageRow}>
            <button type="button" className={css.nbSubpage} onClick={() => { onOpen(target.id) }}>
              {docIcon(target, 16)}
              <span className={`${css.name} ${css.grow}`}>{target.title}</span>
              <ExternalLink size={13} className={css.dim} />
            </button>
            <IconButton icon={X} size="xs" label={t('block.clear')} onClick={() => { update(JSON.stringify({ pageId: '', title: '' })) }} />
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
                v="primary"
                size="xs"
                icon={Plus}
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
      return <SyncedBlockCard block={block} doc={doc} syncedBlocks={syncedBlocks} commands={commands} t={t} onUpdate={update} />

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
        />
      )

    default: return null
  }
}

/** Small icon helper re-exported for subpage cards. */
export { FileText as DefaultPageIcon }
