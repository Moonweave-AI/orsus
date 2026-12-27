/* oxlint-disable @stylistic/max-len -- dense picker props stay compact */
/**
 * Doc icon popover: the shared icon picker with Docs emoji and image upload,
 * used by SpaceDocHeader and database rows.
 * @module @moonweaveai/orsus-experimental-client-ui-docs/DocIconPicker
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { IconPicker, MenuSurface, isComposingKey } from '@moonweaveai/orsus-client-ui-primitives'
import { EMOJI_GROUPS } from './icon-catalog.ts'
import type { DocsT } from './locales.ts'
import { parseDocIcon } from './tree.ts'
import css from './Docs.module.css'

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

/**
 * Read a picture as a data URL no larger than `maxDim` on its longer side; the original stays when it cannot be redrawn.
 * @param file - picked picture.
 * @param onReady - receives the data URL.
 * @param maxDim - longest side in pixels.
 * @param type - encoding of the redrawn picture.
 */
export function resizeDataUrl(file: File, onReady: (dataUrl: string) => void, maxDim = 128, type = 'image/png'): void {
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
        const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1))
        canvas.width = Math.max(1, Math.round((img.width || maxDim) * scale))
        canvas.height = Math.max(1, Math.round((img.height || maxDim) * scale))
        const ctx = canvas.getContext('2d')
        if (!ctx) { onReady(raw); return }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
        const out = canvas.toDataURL(type, 0.85)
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
 * Render the trigger and, when open, the icon picker popover.
 * @param props - translator, current icon value, trigger renderer, and selection callback.
 * @returns trigger and portaled popover when open.
 */
export function DocIconPicker(props: DocIconPickerProps): ReactNode {
  const { t, value, trigger, onSelect } = props
  const parsed = useMemo(() => parseDocIcon(value), [value])
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState<{ readonly left: number; readonly top: number }>({ left: 16, top: 80 })
  const anchorRef = useRef<HTMLElement | null>(null)
  const popRef = useRef<HTMLDivElement>(null)

  const openPicker = (): void => {
    if (open) { setOpen(false); return }
    const rect = anchorRef.current?.getBoundingClientRect()
    if (rect) {
      const w = 376
      const h = 420
      const maxLeft = typeof window !== 'undefined' ? Math.max(8, window.innerWidth - w - 12) : 600
      const maxTop = typeof window !== 'undefined' ? Math.max(8, window.innerHeight - h - 12) : 400
      setPos({
        left: Math.max(8, Math.min(rect.left, maxLeft)),
        top: rect.bottom + h > (typeof window !== 'undefined' ? window.innerHeight : 800) ? Math.max(8, Math.min(rect.top - h - 6, maxTop)) : rect.bottom + 6,
      })
    }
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
      if (e.key === 'Escape' && !isComposingKey(e)) { e.preventDefault(); e.stopPropagation(); setOpen(false) }
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open])

  const emojiGroups = useMemo(() => EMOJI_GROUPS.map(group => ({ id: group.id, label: t(`icon.cat.${group.id}`), items: group.items })), [t])
  const choose = (icon: string | null): void => {
    onSelect(icon)
    setOpen(false)
  }

  const image = parsed?.kind === 'image' ? parsed : undefined
  // A name saved without the prefix is a catalog icon in the default colour.
  const current = parsed?.kind === 'lucide' ? `icon:lucide:${parsed.name}:${parsed.color}`
    : image !== undefined ? `icon:img:${image.src}` : value ?? null
  const portalRoot = typeof document === 'undefined' ? null : document.body

  return (
    <>
      {trigger({
        ref: (el) => { anchorRef.current = el },
        open,
        onClick: openPicker,
      })}
      {open && portalRoot !== null && createPortal(
        <MenuSurface
          ref={popRef}
          className={css.iconPop}
          data-popover-portal=""
          role="dialog"
          aria-label={t('icon.change')}
          style={{ left: pos.left, top: pos.top }}
        >
          <IconPicker
            value={current}
            onChange={choose}
            emojiGroups={emojiGroups}
            upload={{
              tab: t('icon.tab.upload'),
              hint: t('icon.uploadHint'),
              file: {
                label: t('icon.uploadFile'),
                onFile: (file) => { resizeDataUrl(file, (dataUrl) => { choose(`icon:img:${dataUrl}`) }) },
              },
              link: {
                label: t('icon.urlPlaceholder'),
                apply: t('icon.applyUrl'),
                invalid: t('icon.urlInvalid'),
                initial: image?.src.startsWith('http') === true ? image.src : undefined,
                onLink: (url) => { choose(`icon:img:${url}`) },
              },
            }}
          />
        </MenuSurface>,
        portalRoot,
      )}
    </>
  )
}
