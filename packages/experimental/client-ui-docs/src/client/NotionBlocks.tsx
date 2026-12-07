/**
 * Interactive Notion-style block components rendered by DocPage's `special` callback:
 * subpage, page_link, image (with Lightbox), video (YouTube/Bilibili/Vimeo/HTML5), audio, file, bookmark,
 * inline_db, linked_db, toc, math, button, breadcrumbs, tabs, synced, toggle_h1..h3, columns, and ai_block.
 * @module @moonweaveai/cantilune-experimental-client-ui-docs/NotionBlocks
 */

import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowRight, Bookmark, ChevronDown, ChevronRight, Columns2, Database, Download, ExternalLink, File as FileIcon,
  FilePlus2, FileText, Film, Globe, Image as ImageIcon, Link2, Music, Play, Plus, RefreshCw, Settings2, Sigma,
  Sparkles, Trash2, Upload, X, ZoomIn,
} from 'lucide-react'
import { lab } from '@moonweaveai/cantilune-client-ui-primitives'
import type { DocsController } from './controller.ts'
import { DatabaseSurface } from './DatabaseSurface.tsx'
import type { DocsT } from './locales.ts'
import { newBlockId, parseBlockPayload, type Block } from './markdown.ts'
import { buildTree, docIcon, flatten } from './tree.ts'
import type { DbViewKind, DocEntity, Person } from './types.ts'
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

/* ---------- Lightweight LaTeX to Unicode/styled math preview ---------- */
const LATEX_SYMBOLS: readonly [RegExp, string][] = [
  [/\\alpha\b/g, 'α'], [/\\beta\b/g, 'β'], [/\\gamma\b/g, 'γ'], [/\\delta\b/g, 'δ'], [/\\epsilon\b/g, 'ε'],
  [/\\theta\b/g, 'θ'], [/\\lambda\b/g, 'λ'], [/\\mu\b/g, 'μ'], [/\\pi\b/g, 'π'], [/\\sigma\b/g, 'σ'],
  [/\\phi\b/g, 'φ'], [/\\omega\b/g, 'ω'], [/\\Delta\b/g, 'Δ'], [/\\Sigma\b/g, 'Σ'], [/\\Omega\b/g, 'Ω'],
  [/\\sum\b/g, '∑'], [/\\prod\b/g, '∏'], [/\\int\b/g, '∫'], [/\\infty\b/g, '∞'], [/\\partial\b/g, '∂'],
  [/\\nabla\b/g, '∇'], [/\\pm\b/g, '±'], [/\\times\b/g, '×'], [/\\cdot\b/g, '·'], [/\\div\b/g, '÷'],
  [/\\leq\b/g, '≤'], [/\\geq\b/g, '≥'], [/\\neq\b/g, '≠'], [/\\approx\b/g, '≈'], [/\\equiv\b/g, '≡'],
  [/\\in\b/g, '∈'], [/\\subset\b/g, '⊂'], [/\\to\b/g, '→'], [/\\rightarrow\b/g, '→'], [/\\Rightarrow\b/g, '⇒'],
  [/\\forall\b/g, '∀'], [/\\exists\b/g, '∃'],
]

function formatMathPreview(tex: string): string {
  let out = tex
    .replace(/\\frac\{([^}]+)\}\{([^}]+)\}/g, '($1) / ($2)')
    .replace(/\\sqrt\{([^}]+)\}/g, '√($1)')
    .replace(/\^\{([^}]+)\}/g, '^($1)')
    .replace(/_\{([^}]+)\}/g, '_($1)')
  for (const [re, sym] of LATEX_SYMBOLS) out = out.replace(re, sym)
  return out
}

function parseVideoEmbed(rawUrl: string): { readonly kind: 'iframe'; readonly src: string } | { readonly kind: 'video'; readonly src: string } | null {
  const url = rawUrl.trim()
  if (url === '') return null
  const yt = /(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/)([A-Za-z0-9_-]{6,})/.exec(url)
  if (yt) return { kind: 'iframe', src: `https://www.youtube.com/embed/${yt[1]}` }
  const bili = /bilibili\.com\/video\/(BV[A-Za-z0-9]+)/.exec(url)
  if (bili) return { kind: 'iframe', src: `https://player.bilibili.com/player.html?bvid=${bili[1]}&high_quality=1` }
  const vimeo = /vimeo\.com\/(\d+)/.exec(url)
  if (vimeo) return { kind: 'iframe', src: `https://player.vimeo.com/video/${vimeo[1]}` }
  if (/^(?:https?:\/\/|data:video\/|blob:)/i.test(url)) return { kind: 'video', src: url }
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

/** Props passed to {@link NotionSpecialBlock}. */
export interface NotionSpecialBlockProps {
  readonly block: Block
  readonly blocks: readonly Block[]
  readonly doc: DocEntity
  readonly docs: readonly DocEntity[]
  readonly people: readonly Person[]
  readonly t: DocsT
  readonly lang: string
  readonly now: number
  readonly commands: DocsController
  readonly onOpen: (id: string) => void
  readonly onUpdateBlock: (id: string, nextText: string) => void
  readonly onInsertAfter: (id: string, inserted: readonly Block[]) => void
}

function SyncedBlockCard({
  block, t, onUpdate,
}: {
  readonly block: Block
  readonly t: DocsT
  readonly onUpdate: (nextText: string) => void
}): ReactNode {
  const payload = parseBlockPayload<{ syncId: string; text: string }>(block.text, { syncId: `sync-${block.id}`, text: '' })
  useEffect(() => {
    if (getSyncedBlockText(payload.syncId) === undefined && payload.text !== '') {
      setSyncedBlockText(payload.syncId, payload.text)
    }
  }, [payload.syncId, payload.text])

  const liveText = useSyncExternalStore(
    subscribeSynced,
    () => getSyncedBlockText(payload.syncId) ?? payload.text,
  )

  return (
    <div className={css.nbSynced} data-sync-id={payload.syncId}>
      <div className={css.nbSyncedHead}>
        <RefreshCw size={12} />
        <span>{t('block.synced.label')}</span>
        <Badge>{payload.syncId}</Badge>
      </div>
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
        }}
      />
    </div>
  )
}

interface MediaBlockCardProps {
  readonly block: Block
  readonly t: DocsT
  readonly onUpdate: (nextText: string) => void
}

function useMediaUrlBlock(block: Block) {
  const payload = parseBlockPayload<{ url: string; caption: string }>(block.text, { url: '', caption: '' })
  const [urlDraft, setUrlDraft] = useState(payload.url)
  return { payload, urlDraft, setUrlDraft }
}

function ImageBlockCard({ block, t, onUpdate }: MediaBlockCardProps): ReactNode {
  const { payload, urlDraft, setUrlDraft } = useMediaUrlBlock(block)
  const [lightboxOpen, setLightboxOpen] = useState(false)
  const portalRoot = typeof document === 'undefined' ? null : document.body

  const commit = (url: string, caption = payload.caption): void => {
    onUpdate(JSON.stringify({ url, caption }))
  }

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
            <Upload size={13} />
            <span>{t('block.upload')}</span>
            <input
              type="file"
              accept="image/*"
              style={{ display: 'none' }}
              onChange={(e) => {
                const file = e.target.files?.[0]
                if (!file) return
                const reader = new FileReader()
                reader.onload = () => {
                  if (typeof reader.result === 'string') commit(reader.result, payload.caption || file.name)
                }
                reader.readAsDataURL(file)
              }}
            />
          </label>
        </div>
      ) : (
        <figure className={css.nbFigure}>
          <div className={css.nbImgWrap} onClick={() => { setLightboxOpen(true) }}>
            <img src={payload.url} alt={payload.caption || t('block.image.alt')} className={css.nbImg} />
            <span className={css.nbImgZoom}><ZoomIn size={14} /></span>
          </div>
          <div className={css.nbCaptionRow}>
            <input
              type="text"
              className={css.nbCaptionInput}
              value={payload.caption}
              placeholder={t('block.captionPh')}
              aria-label={t('block.captionPh')}
              onChange={(e) => { commit(payload.url, e.target.value) }}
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
          <img src={payload.url} alt={payload.caption || t('block.image.alt')} className={css.nbLightboxImg} onClick={(e) => { e.stopPropagation() }} />
          {payload.caption && <span className={css.nbLightboxCap}>{payload.caption}</span>}
        </div>,
        portalRoot,
      )}
    </div>
  )
}

function VideoBlockCard({ block, t, onUpdate }: MediaBlockCardProps): ReactNode {
  const { payload, urlDraft, setUrlDraft } = useMediaUrlBlock(block)
  const embed = parseVideoEmbed(payload.url)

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
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); onUpdate(JSON.stringify({ url: urlDraft.trim(), caption: payload.caption })) } }}
          />
          <Button v="primary" size="xs" onClick={() => { onUpdate(JSON.stringify({ url: urlDraft.trim(), caption: payload.caption })) }}>{t('block.apply')}</Button>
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
              onChange={(e) => { onUpdate(JSON.stringify({ url: payload.url, caption: e.target.value })) }}
            />
            <IconButton icon={X} size="xs" label={t('block.clear')} onClick={() => { setUrlDraft(''); onUpdate(JSON.stringify({ url: '', caption: '' })) }} />
          </div>
        </div>
      )}
    </div>
  )
}

function AudioBlockCard({
  block, t, onUpdate,
}: {
  readonly block: Block
  readonly t: DocsT
  readonly onUpdate: (nextText: string) => void
}): ReactNode {
  const payload = parseBlockPayload<{ url: string; title: string }>(block.text, { url: '', title: '' })
  const [urlDraft, setUrlDraft] = useState(payload.url)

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
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); onUpdate(JSON.stringify({ url: urlDraft.trim(), title: payload.title })) } }}
          />
          <Button v="primary" size="xs" onClick={() => { onUpdate(JSON.stringify({ url: urlDraft.trim(), title: payload.title })) }}>{t('block.apply')}</Button>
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
              onChange={(e) => { onUpdate(JSON.stringify({ url: payload.url, title: e.target.value })) }}
            />
            <IconButton icon={X} size="xs" label={t('block.clear')} onClick={() => { setUrlDraft(''); onUpdate(JSON.stringify({ url: '', title: '' })) }} />
          </div>
          <audio controls src={payload.url} className={css.nbAudioEl} />
        </div>
      )}
    </div>
  )
}

function FileBlockCard({
  block, t, onUpdate,
}: {
  readonly block: Block
  readonly t: DocsT
  readonly onUpdate: (nextText: string) => void
}): ReactNode {
  const payload = parseBlockPayload<{ name: string; url: string; size: string; mime: string }>(
    block.text,
    { name: '', url: '', size: '', mime: '' },
  )
  const [urlDraft, setUrlDraft] = useState(payload.url)

  return (
    <div className={css.nbCard}>
      {payload.url === '' && payload.name === '' ? (
        <div className={css.nbMediaEmpty}>
          <FileIcon size={18} />
          <input
            type="url"
            className={css.nbInput}
            value={urlDraft}
            onChange={(e) => { setUrlDraft(e.target.value) }}
            placeholder={t('block.file.urlPh')}
            aria-label={t('block.file.urlPh')}
          />
          <Button
            v="primary"
            size="xs"
            onClick={() => {
              const u = urlDraft.trim()
              if (u === '') return
              const name = u.split('/').pop() || 'attachment'
              onUpdate(JSON.stringify({ name, url: u, size: '', mime: 'LINK' }))
            }}
          >
            {t('block.apply')}
          </Button>
          <label className={css.nbUploadLbl}>
            <Upload size={13} />
            <span>{t('block.upload')}</span>
            <input
              type="file"
              style={{ display: 'none' }}
              onChange={(e) => {
                const file = e.target.files?.[0]
                if (!file) return
                const reader = new FileReader()
                reader.onload = () => {
                  const kb = file.size < 1024 ? `${file.size} B` : `${Math.round(file.size / 1024)} KB`
                  onUpdate(JSON.stringify({
                    name: file.name,
                    url: typeof reader.result === 'string' ? reader.result : '',
                    size: kb,
                    mime: file.name.split('.').pop()?.toUpperCase() || 'FILE',
                  }))
                }
                reader.readAsDataURL(file)
              }}
            />
          </label>
        </div>
      ) : (
        <div className={css.nbFileCard}>
          <FileIcon size={18} />
          <div className={css.grow}>
            <div className={css.name}>{payload.name || t('slash.file')}</div>
            <div className={css.caption}>{[payload.mime, payload.size].filter(Boolean).join(' · ')}</div>
          </div>
          {payload.url && (
            <a href={payload.url} download={payload.name} target="_blank" rel="noreferrer noopener" className={css.nbFileLink}>
              <Download size={14} />{t('block.download')}
            </a>
          )}
          <IconButton icon={X} size="xs" label={t('block.clear')} onClick={() => { setUrlDraft(''); onUpdate(JSON.stringify({ name: '', url: '', size: '', mime: '' })) }} />
        </div>
      )}
    </div>
  )
}

function BookmarkBlockCard({
  block, t, onUpdate,
}: {
  readonly block: Block
  readonly t: DocsT
  readonly onUpdate: (nextText: string) => void
}): ReactNode {
  const payload = parseBlockPayload<{ url: string; title: string; description: string }>(
    block.text,
    { url: '', title: '', description: '' },
  )
  const [editing, setEditing] = useState(payload.url === '')
  const [urlDraft, setUrlDraft] = useState(payload.url)
  const [titleDraft, setTitleDraft] = useState(payload.title)
  const [descDraft, setDescDraft] = useState(payload.description)
  const href = safeHref(payload.url)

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
            <Button
              v="primary"
              size="xs"
              onClick={() => {
                const u = urlDraft.trim()
                if (u === '') return
                onUpdate(JSON.stringify({ url: u, title: titleDraft.trim() || domainOf(u), description: descDraft.trim() }))
                setEditing(false)
              }}
            >
              {t('block.apply')}
            </Button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className={css.nbBookmark}>
      <a href={href ?? payload.url} target="_blank" rel="noreferrer noopener" className={css.nbBookmarkLink}>
        <div className={css.nbBookmarkBody}>
          <div className={css.name}>{payload.title || domainOf(payload.url)}</div>
          {payload.description && <div className={css.caption}>{payload.description}</div>}
          <div className={css.nbBookmarkDomain}><Globe size={12} /><span>{domainOf(payload.url)}</span></div>
        </div>
        <span className={css.nbBookmarkThumb}><Bookmark size={18} /></span>
      </a>
      <IconButton icon={Settings2} size="xs" label={t('block.configure')} onClick={() => { setEditing(true) }} />
    </div>
  )
}

function MathBlockCard({
  block, t, onUpdate,
}: {
  readonly block: Block
  readonly t: DocsT
  readonly onUpdate: (nextText: string) => void
}): ReactNode {
  const payload = parseBlockPayload<{ tex: string }>(block.text, { tex: 'E = mc^2' })
  const [editing, setEditing] = useState(payload.tex.trim() === '')

  return (
    <div className={css.nbMath}>
      <div className={css.nbMathDisplay} onClick={() => { setEditing(v => !v) }}>
        <Sigma size={15} className={css.dim} />
        <span className={css.nbMathFormula}>{payload.tex.trim() === '' ? t('block.math.placeholder') : formatMathPreview(payload.tex)}</span>
      </div>
      {editing && (
        <div className={css.nbMathEditor}>
          <input
            type="text"
            autoFocus
            className={css.nbInput}
            value={payload.tex}
            placeholder={t('block.math.placeholder')}
            aria-label={t('slash.math')}
            onChange={(e) => { onUpdate(JSON.stringify({ tex: e.target.value })) }}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); setEditing(false) } }}
          />
          <Button v="primary" size="xs" onClick={() => { setEditing(false) }}>{t('done')}</Button>
        </div>
      )}
    </div>
  )
}

function TabsBlockCard({
  block, t, onUpdate,
}: {
  readonly block: Block
  readonly t: DocsT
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
      <textarea
        className={css.nbTextarea}
        value={activeTab.body}
        rows={3}
        placeholder={t('block.tabs.bodyPh')}
        aria-label={t('block.tabs.bodyPh')}
        onChange={(e) => { save(tabs.map((it, i) => i === activeIdx ? { ...it, body: e.target.value } : it), activeIdx) }}
      />
    </div>
  )
}

function ColumnsBlockCard({
  block, t, onUpdate,
}: {
  readonly block: Block
  readonly t: DocsT
  readonly onUpdate: (nextText: string) => void
}): ReactNode {
  const payload = parseBlockPayload<{ cols: string[] }>(block.text, { cols: ['', ''] })
  const cols = payload.cols.length >= 2 ? payload.cols : ['', '']

  const save = (nextCols: string[]): void => { onUpdate(JSON.stringify({ cols: nextCols })) }

  return (
    <div className={css.nbColsWrap}>
      <div className={css.nbColsHead}>
        <Columns2 size={13} />
        <span className={css.caption}>{t('block.columns.count', { count: cols.length })}</span>
        <span className={css.grow} />
        {cols.length < 3 && (
          <Button v="ghost" size="xs" icon={Plus} onClick={() => { save([...cols, '']) }}>{t('block.columns.add')}</Button>
        )}
        {cols.length > 2 && (
          <Button v="ghost" size="xs" icon={Trash2} onClick={() => { save(cols.slice(0, -1)) }}>{t('block.columns.remove')}</Button>
        )}
      </div>
      <div className={css.nbColsGrid} style={{ gridTemplateColumns: `repeat(${cols.length}, minmax(0, 1fr))` }}>
        {cols.map((colText, idx) => (
          <textarea
            key={idx}
            className={css.nbColBox}
            rows={4}
            value={colText}
            placeholder={t('block.columns.ph', { n: idx + 1 })}
            aria-label={t('block.columns.ph', { n: idx + 1 })}
            onChange={(e) => { save(cols.map((c, i) => i === idx ? e.target.value : c)) }}
          />
        ))}
      </div>
    </div>
  )
}

function ToggleHeadingCard({
  block, level, t, onUpdate,
}: {
  readonly block: Block
  readonly level: 1 | 2 | 3
  readonly t: DocsT
  readonly onUpdate: (nextText: string) => void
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
      </div>
      {payload.open && (
        <textarea
          className={css.nbToggleHBody}
          rows={2}
          value={payload.body}
          placeholder={t('block.toggle.bodyPh')}
          aria-label={t('block.toggle.bodyPh')}
          onChange={(e) => { save({ body: e.target.value }) }}
        />
      )}
    </div>
  )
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
    action: 'add_block' | 'add_db_row' | 'open_page'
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

  const execute = async (): Promise<void> => {
    if (payload.action === 'add_block') {
      onInsertAfter([{ id: newBlockId(), type: 'todo', text: payload.payload || t('block.button.newItem'), checked: false }])
    } else if (payload.action === 'add_db_row' && payload.targetId !== '') {
      await commands.run('createDbRow', { docId: payload.targetId, title: payload.payload || t('block.button.newItem'), status: 'todo' })
    } else if (payload.action === 'open_page' && payload.targetId !== '') {
      onOpen(payload.targetId)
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
          </select>
          {payload.action !== 'open_page' && (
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
        </div>
      )}
    </div>
  )
}

function AiAssistCard({
  block, doc, blocks, t, onUpdate, onInsertAfter,
}: {
  readonly block: Block
  readonly doc: DocEntity
  readonly blocks: readonly Block[]
  readonly t: DocsT
  readonly onUpdate: (nextText: string) => void
  readonly onInsertAfter: (inserted: readonly Block[]) => void
}): ReactNode {
  const payload = parseBlockPayload<{ prompt: string; output: string }>(block.text, { prompt: '', output: '' })

  const runDraft = (): void => {
    const q = payload.prompt.trim()
    const headings = blocks
      .filter(b => b.type === 'h1' || b.type === 'h2' || b.type === 'h3' || b.type === 'h4')
      .map(b => b.text)
      .filter(Boolean)
    const draftLines = [
      q !== '' ? `${t('block.ai.draftPrefix')}${q}` : `${t('block.ai.summaryPrefix')}${doc.title}`,
      ...(headings.length > 0 ? headings.map(h => `• ${h}`) : [`• ${t('block.ai.point1')}`, `• ${t('block.ai.point2')}`]),
    ]
    onUpdate(JSON.stringify({ prompt: payload.prompt, output: draftLines.join('\n') }))
  }

  return (
    <div className={css.nbAi}>
      <div className={css.nbAiHead}>
        <Sparkles size={14} />
        <span className={css.name}>{t('slash.ai_block')}</span>
      </div>
      <div className={css.nbAiRow}>
        <input
          type="text"
          className={css.nbInput}
          value={payload.prompt}
          placeholder={t('block.ai.promptPh')}
          aria-label={t('block.ai.promptPh')}
          onChange={(e) => { onUpdate(JSON.stringify({ ...payload, prompt: e.target.value })) }}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); runDraft() } }}
        />
        <Button v="primary" size="xs" icon={Sparkles} onClick={runDraft}>{t('block.ai.generate')}</Button>
      </div>
      {payload.output && (
        <div className={css.nbAiOut}>
          <pre className={css.nbAiPre}>{payload.output}</pre>
          <Button
            v="secondary"
            size="xs"
            icon={Plus}
            onClick={() => {
              const lines = payload.output.split('\n').filter(Boolean)
              onInsertAfter(lines.map(line => ({
                id: newBlockId(),
                type: line.startsWith('• ') ? 'bullet' : 'p',
                text: line.startsWith('• ') ? line.slice(2) : line,
              })))
            }}
          >
            {t('block.ai.insert')}
          </Button>
        </div>
      )}
    </div>
  )
}

/**
 * Render any Notion special directive block inside DocPage's BlockEditor.
 * @param props - block data, page context, docs, commands, and mutators.
 * @returns rendered interactive block component, or null if not handled.
 */
export function NotionSpecialBlock(props: NotionSpecialBlockProps): ReactNode {
  const { block, blocks, doc, docs, people, t, lang, now, commands, onOpen, onUpdateBlock, onInsertAfter } = props
  const [search, setSearch] = useState('')
  const liveDocs = useMemo(() => docs.filter(d => d.trashed !== true), [docs])
  const dbDocs = useMemo(() => liveDocs.filter(d => d.kind === 'db'), [liveDocs])
  const update = (nextText: string): void => { onUpdateBlock(block.id, nextText) }
  const insertAfter = (inserted: readonly Block[]): void => { onInsertAfter(block.id, inserted) }

  switch (block.type) {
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

    case 'image': return <ImageBlockCard block={block} t={t} onUpdate={update} />
    case 'video': return <VideoBlockCard block={block} t={t} onUpdate={update} />
    case 'audio': return <AudioBlockCard block={block} t={t} onUpdate={update} />
    case 'file': return <FileBlockCard block={block} t={t} onUpdate={update} />
    case 'bookmark': return <BookmarkBlockCard block={block} t={t} onUpdate={update} />

    case 'inline_db': {
      const payload = parseBlockPayload<{ dbId: string; viewKind: DbViewKind }>(block.text, { dbId: '', viewKind: 'table' })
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
          onViewKindChange={(nextKind) => { update(JSON.stringify({ ...payload, viewKind: nextKind })) }}
        />
      )
    }

    case 'linked_db': {
      const payload = parseBlockPayload<{ dbId: string; viewKind: DbViewKind }>(block.text, { dbId: '', viewKind: 'table' })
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
              onViewKindChange={(nextKind) => { update(JSON.stringify({ ...payload, viewKind: nextKind })) }}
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

    case 'tabs': return <TabsBlockCard block={block} t={t} onUpdate={update} />
    case 'synced': return <SyncedBlockCard block={block} t={t} onUpdate={update} />
    case 'toggle_h1': return <ToggleHeadingCard block={block} level={1} t={t} onUpdate={update} />
    case 'toggle_h2': return <ToggleHeadingCard block={block} level={2} t={t} onUpdate={update} />
    case 'toggle_h3': return <ToggleHeadingCard block={block} level={3} t={t} onUpdate={update} />
    case 'columns': return <ColumnsBlockCard block={block} t={t} onUpdate={update} />
    case 'ai_block': return <AiAssistCard block={block} doc={doc} blocks={blocks} t={t} onUpdate={update} onInsertAfter={insertAfter} />
    default: return null
  }
}

/** Small icon helper re-exported for subpage cards. */
export { FileText as DefaultPageIcon }
