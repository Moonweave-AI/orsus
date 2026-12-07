/* oxlint-disable @stylistic/max-len -- dense icon picker tabs and grids stay compact */
/**
 * Notion-style 3-tab Icon Picker popover (Emoji, 200+ colored Lucide Icons, Custom Image Upload / URL)
 * used by SpaceDocHeader and database rows.
 * @module @moonweaveai/cantilune-experimental-client-ui-docs/DocIconPicker
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Shuffle, Trash2, Upload } from 'lucide-react'
import { lab } from '@moonweaveai/cantilune-client-ui-primitives'
import { EMOJI_GROUPS, ICON_COLORS, ICON_COLOR_MAP, VECTOR_ICON_KEYS, VECTOR_ICON_MAP, type IconColorKey } from './icon-catalog.ts'
import type { DocsKey, DocsT } from './locales.ts'
import { DOC_ICONS, parseDocIcon } from './tree.ts'
import css from './Docs.module.css'

const { Button } = lab

/** Active tab inside {@link DocIconPicker}. */
export type IconPickerTab = 'emoji' | 'icons' | 'upload'

/** Props of {@link DocIconPicker}. */
export interface DocIconPickerProps {
  /** Bound Docs translator. */
  readonly t: DocsT
  /** Current icon string (emoji, legacy Lucide key, `icon:lucide:<name>:<color>`, or `icon:img:<url>`). */
  readonly value?: string | undefined
  /** Trigger element renderer receiving ref, open state, and toggle handler. */
  readonly trigger: (props: { readonly ref: (el: HTMLElement | null) => void; readonly open: boolean; readonly onClick: () => void }) => ReactNode
  /** Called with the chosen icon value, or `null` when removing the icon. */
  readonly onSelect: (icon: string | null) => void
}

function resizeDataUrl(file: File, onReady: (dataUrl: string) => void): void {
  const reader = new FileReader()
  reader.onload = () => {
    const raw = typeof reader.result === 'string' ? reader.result : ''
    if (!raw.startsWith('data:image/')) return
    if (typeof Image === 'undefined' || typeof document === 'undefined') {
      onReady(raw)
      return
    }
    const img = new Image()
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas')
        const maxDim = 128
        const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1))
        canvas.width = Math.max(1, Math.round((img.width || maxDim) * scale))
        canvas.height = Math.max(1, Math.round((img.height || maxDim) * scale))
        const ctx = canvas.getContext('2d')
        if (!ctx) { onReady(raw); return }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
        const out = canvas.toDataURL('image/png')
        onReady(out.startsWith('data:image/') ? out : raw)
      } catch (err) {
        void err
        onReady(raw)
      }
    }
    img.onerror = () => { onReady(raw) }
    img.src = raw
  }
  reader.readAsDataURL(file)
}

/**
 * Render the 3-tab Notion-grade icon picker popover (Emoji, Colored Lucide Icons, Custom Upload/URL).
 * @param props - translator, current icon value, trigger renderer, and selection callback.
 * @returns trigger and portaled popover when open.
 */
export function DocIconPicker(props: DocIconPickerProps): ReactNode {
  const { t, value, trigger, onSelect } = props
  const parsed = useMemo(() => parseDocIcon(value), [value])
  const [open, setOpen] = useState(false)
  const [tab, setTab] = useState<IconPickerTab>(() => (parsed?.kind === 'image' ? 'upload' : parsed?.kind === 'lucide' ? 'icons' : 'emoji'))
  const [query, setQuery] = useState('')
  const [color, setColor] = useState<IconColorKey>(() => (parsed?.kind === 'lucide' ? parsed.color : 'default'))
  const [urlDraft, setUrlDraft] = useState('')
  const [urlError, setUrlError] = useState(false)
  const [pos, setPos] = useState<{ readonly left: number; readonly top: number }>({ left: 16, top: 80 })
  const anchorRef = useRef<HTMLElement | null>(null)
  const popRef = useRef<HTMLDivElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const openPicker = (): void => {
    if (open) { setOpen(false); return }
    const rect = anchorRef.current?.getBoundingClientRect()
    if (rect) {
      const w = 336
      const h = 380
      const maxLeft = typeof window !== 'undefined' ? Math.max(8, window.innerWidth - w - 12) : 600
      const maxTop = typeof window !== 'undefined' ? Math.max(8, window.innerHeight - h - 12) : 400
      setPos({
        left: Math.max(8, Math.min(rect.left, maxLeft)),
        top: rect.bottom + h > (typeof window !== 'undefined' ? window.innerHeight : 800) ? Math.max(8, Math.min(rect.top - h - 6, maxTop)) : rect.bottom + 6,
      })
    }
    setQuery('')
    setUrlError(false)
    if (parsed?.kind === 'lucide') { setColor(parsed.color); setTab('icons') }
    else if (parsed?.kind === 'image') { setTab('upload'); setUrlDraft(parsed.src.startsWith('http') ? parsed.src : '') }
    else setTab('emoji')
    setOpen(true)
  }

  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: Event): void => {
      const target = e.target as Node | null
      if (popRef.current?.contains(target) || anchorRef.current?.contains(target)) return
      setOpen(false)
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setOpen(false) }
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open])

  const filteredEmojiGroups = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (q === '') return EMOJI_GROUPS
    return EMOJI_GROUPS
      .map(group => ({ ...group, items: group.items.filter(it => it.emoji.includes(q) || it.keywords.toLowerCase().includes(q)) }))
      .filter(group => group.items.length > 0)
  }, [query])

  const filteredIcons = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (q === '') return VECTOR_ICON_KEYS
    return VECTOR_ICON_KEYS.filter((key) => {
      if (key.includes(q) || key.replaceAll('-', ' ').includes(q)) return true
      if (key in DOC_ICONS) {
        const label = t(`icon.${key}` as DocsKey).toLowerCase()
        if (label.includes(q)) return true
      }
      return false
    })
  }, [query, t])

  const chooseLucide = (key: string): void => {
    const encoded = color === 'default' && key in DOC_ICONS ? key : `icon:lucide:${key}:${color}`
    onSelect(encoded)
    setOpen(false)
  }

  const chooseRandom = (): void => {
    if (tab === 'icons') {
      const pick = VECTOR_ICON_KEYS[Math.floor(Math.random() * VECTOR_ICON_KEYS.length)] ?? 'rocket'
      const palette = ICON_COLORS[Math.floor(Math.random() * ICON_COLORS.length)]?.id ?? 'blue'
      onSelect(`icon:lucide:${pick}:${palette}`)
    } else {
      const all = EMOJI_GROUPS.flatMap(g => g.items)
      const pick = all[Math.floor(Math.random() * all.length)]?.emoji ?? '✨'
      onSelect(pick)
    }
    setOpen(false)
  }

  const applyUrl = (): void => {
    const trimmed = urlDraft.trim()
    if (!/^https?:\/\/.+/i.test(trimmed) && !/^data:image\//i.test(trimmed)) {
      setUrlError(true)
      return
    }
    setUrlError(false)
    onSelect(`icon:img:${trimmed}`)
    setOpen(false)
  }

  const portalRoot = typeof document === 'undefined' ? null : document.body

  return (
    <>
      {trigger({
        ref: (el) => { anchorRef.current = el },
        open,
        onClick: openPicker,
      })}
      {open && portalRoot !== null && createPortal(
        <div
          ref={popRef}
          className={css.iconPop}
          data-popover-portal=""
          role="dialog"
          aria-label={t('icon.change')}
          style={{ left: pos.left, top: pos.top }}
        >
          <div className={css.iconPopHead}>
            <div className={css.iconPopTabs} role="tablist" aria-label={t('icon.change')}>
              {(['emoji', 'icons', 'upload'] as const).map(tabKey => (
                <button
                  key={tabKey}
                  type="button"
                  role="tab"
                  aria-selected={tab === tabKey}
                  className={css.iconPopTab}
                  onClick={() => { setTab(tabKey); setQuery('') }}
                >
                  {t(`icon.tab.${tabKey}`)}
                </button>
              ))}
            </div>
            <div className={css.iconPopActions}>
              <button
                type="button"
                className={css.iconPopMiniBtn}
                title={t('icon.random')}
                aria-label={t('icon.random')}
                onClick={chooseRandom}
              >
                <Shuffle size={13} />
              </button>
              {value !== undefined && (
                <button
                  type="button"
                  className={css.iconPopMiniBtn}
                  title={t('icon.remove')}
                  aria-label={t('icon.remove')}
                  onClick={() => { onSelect(null); setOpen(false) }}
                >
                  <Trash2 size={13} />
                  <span>{t('icon.remove')}</span>
                </button>
              )}
            </div>
          </div>

          {tab !== 'upload' && (
            <div className={css.iconPopSearchRow}>
              <input
                type="text"
                className={css.iconPopSearch}
                value={query}
                onChange={(e) => { setQuery(e.target.value) }}
                placeholder={t('icon.search')}
                aria-label={t('icon.search')}
              />
            </div>
          )}

          {tab === 'emoji' && (
            <div className={css.iconPopScroll}>
              {filteredEmojiGroups.length === 0 ? (
                <div className={css.iconPopEmpty}>{t('picker.empty')}</div>
              ) : filteredEmojiGroups.map(group => (
                <div key={group.id} className={css.iconPopSection}>
                  <div className={css.iconPopCat}>{t(`icon.cat.${group.id}`)}</div>
                  <div className={css.iconPopGrid}>
                    {group.items.map(item => (
                      <button
                        key={item.emoji}
                        type="button"
                        className={css.iconEmojiCell}
                        data-active={value === item.emoji || undefined}
                        title={item.emoji}
                        aria-label={item.emoji}
                        onClick={() => { onSelect(item.emoji); setOpen(false) }}
                      >
                        {item.emoji}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}

          {tab === 'icons' && (
            <>
              <div className={css.iconColorBar} role="radiogroup" aria-label={t('icon.colorPalette')}>
                {ICON_COLORS.map(swatch => (
                  <button
                    key={swatch.id}
                    type="button"
                    role="radio"
                    aria-checked={color === swatch.id}
                    aria-label={t(`icon.color.${swatch.id}`)}
                    title={t(`icon.color.${swatch.id}`)}
                    className={css.iconColorDot}
                    data-active={color === swatch.id || undefined}
                    onClick={() => { setColor(swatch.id) }}
                  >
                    <span
                      className={css.iconColorFill}
                      style={{ background: swatch.id === 'default' ? 'var(--dsw-text-1)' : swatch.hex }}
                    />
                  </button>
                ))}
              </div>
              <div className={css.iconPopScroll}>
                {filteredIcons.length === 0 ? (
                  <div className={css.iconPopEmpty}>{t('picker.empty')}</div>
                ) : (
                  <div className={css.iconPopGrid}>
                    {filteredIcons.map((key) => {
                      const IconComp = VECTOR_ICON_MAP[key]
                      if (IconComp === undefined) return null
                      const label = key in DOC_ICONS ? t(`icon.${key}` as DocsKey) : key.replaceAll('-', ' ')
                      const isActive = parsed?.kind === 'lucide' && parsed.name === key && parsed.color === color
                      return (
                        <button
                          key={key}
                          type="button"
                          className={css.iconVecCell}
                          data-active={isActive || undefined}
                          title={label}
                          aria-label={label}
                          onClick={() => { chooseLucide(key) }}
                        >
                          <IconComp size={18} strokeWidth={1.65} style={color === 'default' ? undefined : { color: ICON_COLOR_MAP[color] }} />
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>
            </>
          )}

          {tab === 'upload' && (
            <div className={css.iconUploadPane}>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                style={{ display: 'none' }}
                aria-label={t('icon.uploadFile')}
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  if (file === undefined) return
                  resizeDataUrl(file, (dataUrl) => {
                    onSelect(`icon:img:${dataUrl}`)
                    setOpen(false)
                  })
                }}
              />
              <Button v="secondary" size="sm" icon={Upload} onClick={() => { fileInputRef.current?.click() }}>
                {t('icon.uploadFile')}
              </Button>
              <span className={css.caption}>{t('icon.uploadHint')}</span>
              <div className={css.iconUrlRow}>
                <input
                  type="url"
                  className={css.iconPopSearch}
                  value={urlDraft}
                  onChange={(e) => { setUrlDraft(e.target.value); setUrlError(false) }}
                  placeholder={t('icon.urlPlaceholder')}
                  aria-label={t('icon.urlPlaceholder')}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); applyUrl() } }}
                />
                <Button v="primary" size="sm" onClick={applyUrl}>{t('icon.applyUrl')}</Button>
              </div>
              {urlError && <span className={css.iconUrlErr}>{t('icon.urlInvalid')}</span>}
            </div>
          )}
        </div>,
        portalRoot,
      )}
    </>
  )
}
