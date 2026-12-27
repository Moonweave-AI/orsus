/**
 * Shared Notion-grade Space document chrome for pages, databases, and folders: cover banner, hover action strip
 * (Add icon / Add cover), interactive 3-tab icon picker (Emoji / Colored Lucide Icons / Upload), inline-editable
 * title, and full-width PageFrame.
 * @module @moonweaveai/orsus-experimental-client-ui-docs/SpaceDocHeader
 */

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { ImagePlus, SmilePlus, Table2 } from 'lucide-react'
import { kit, Button } from '@moonweaveai/orsus-client-ui-primitives'
import type { DocsController, Outcome } from './controller.ts'
import { DocIconPicker, resizeDataUrl } from './DocIconPicker.tsx'
import type { DocsT } from './locales.ts'
import { docIcon } from './tree.ts'
import type { DocEntity } from './types.ts'
import css from './Docs.module.css'

const { InlineText, Menu, PageFrame } = kit

/** Supported cover banner gradient preset names. */
export const COVER_PRESETS = ['aurora', 'dusk', 'ocean', 'forest', 'amber', 'slate'] as const

const COVER_PRESET_SET = new Set<string>(COVER_PRESETS)
const COVER_IMAGE_RE = /^(?:https?:\/\/|data:image\/|blob:|\/)/iu
const COVER_CSS_BG_RE = /^(?:linear-gradient|radial-gradient|conic-gradient|#|oklch|oklab|rgb|hsl)/iu

/**
 * Resolve a persisted Space document `cover` string into preset attribute and/or inline CSS style.
 * Supports built-in gradient presets, uploaded `data:image/...` or `http(s)://` image covers, and CSS backgrounds.
 * @param cover - Persisted cover token or image URL.
 * @returns Preset name (when matched) and optional inline style for the cover banner element.
 */
export function resolveDocCoverPresentation(cover: string | undefined): {
  readonly preset?: string
  readonly style?: CSSProperties
} | null {
  if (cover === undefined) return null
  const trimmed = cover.trim()
  if (trimmed === '') return null
  if (COVER_PRESET_SET.has(trimmed)) {
    return { preset: trimmed }
  }
  if (COVER_IMAGE_RE.test(trimmed)) {
    return {
      style: {
        backgroundImage: `url(${JSON.stringify(trimmed)})`,
        backgroundSize: 'cover',
        backgroundPosition: 'center',
        backgroundRepeat: 'no-repeat',
      },
    }
  }
  if (COVER_CSS_BG_RE.test(trimmed)) {
    return { style: { background: trimmed } }
  }
  return { preset: 'aurora' }
}

/** Props of {@link SpaceDocHeader}. */
export interface SpaceDocHeaderProps {
  /** Bound Docs translator. */
  readonly t: DocsT
  /** Docs controller used to persist icon, cover, and title changes. */
  readonly commands: DocsController
  /** Open page, database, or folder entity. */
  readonly doc: DocEntity
  /** Default PageFrame reading width before any per-page Full width override. */
  readonly width?: 'read' | 'wide' | 'full' | 'bleed' | 'work'
  /** Optional side rail rendered beside the main column (e.g. document outline). */
  readonly aside?: ReactNode
  /** `db` renders only the database page head: a 40 px icon, the title, and `children` below it. */
  readonly layout?: 'page' | 'db'
  /** The reader may not write: the icon, cover and title cannot be changed. */
  readonly readOnly?: boolean
  /** The page is empty: an unnamed one opens with the caret in its title. */
  readonly nameFirst?: boolean
  /** Reports a refused title. */
  readonly report?: (outcome: Outcome) => void
  /** More buttons of the strip above the title, after icon and cover. */
  readonly actions?: ReactNode
  /** Main document body rendered inside the shared PageFrame. */
  readonly children: ReactNode
}

/**
 * Render the shared Space document layout with cover banner, hover icon/cover strip, 3-tab icon picker,
 * inline-editable `<h1>` title, and full-width-aware `<PageFrame>`.
 * @param props - translator, controller, doc entity, optional width/aside, and body children.
 * @returns the wrapped document article.
 */
export function SpaceDocHeader(props: SpaceDocHeaderProps): ReactNode {
  const { t, commands, doc, width = 'read', aside, layout = 'page', readOnly = false, nameFirst = false, report, actions, children } = props
  // A page nobody named yet shows the placeholder, so its first name is typed into an empty field.
  const ownTitle = doc.title === t('title.untitled') ? '' : doc.title
  const [title, setTitle] = useState(ownTitle)
  // Decided once: emptying the page later must not pull the caret out of its text. A touch screen would open its keyboard.
  const [startsInTitle] = useState(() => nameFirst && !readOnly && ownTitle === ''
    && (window as { matchMedia?: Window['matchMedia'] }).matchMedia?.('(pointer: coarse)').matches !== true)
  const coverInputRef = useRef<HTMLInputElement | null>(null)
  useEffect(() => { setTitle(ownTitle) }, [ownTitle, doc.id])

  const rename = (next: string): void => {
    const text = next.trim()
    if (text === '' || text === doc.title) { setTitle(ownTitle); return }
    void commands.run('renameDoc', { id: doc.id, title: text }).then((outcome) => {
      if (outcome.ok) return
      setTitle(ownTitle)
      report?.(outcome)
    })
  }

  const setIcon = (icon: string | null): void => {
    void commands.run('setDocIcon', { id: doc.id, icon }).then((outcome) => { if (!outcome.ok) report?.(outcome) })
  }

  const coverPresentation = resolveDocCoverPresentation(doc.cover)

  const coverItems: kit.MenuEntry[] = [
    ...COVER_PRESETS.map(preset => ({
      id: preset,
      label: t(`cover.preset.${preset}`),
      checked: doc.cover === preset,
      role: 'menuitemradio' as const,
      onSelect: () => { void commands.run('setDocMeta', { id: doc.id, cover: preset }) },
    })),
    { type: 'sep' as const },
    {
      id: 'upload',
      label: t('cover.upload'),
      onSelect: () => { coverInputRef.current?.click() },
    },
    ...(coverPresentation === null ? [] : [{ type: 'sep' as const }, {
      id: 'remove',
      label: t('cover.remove'),
      onSelect: () => { void commands.run('setDocMeta', { id: doc.id, cover: null }) },
    }]),
  ]

  const showHoverStrip = !readOnly && (doc.icon === undefined || coverPresentation === null || actions !== undefined)

  const fileInput = (
    <input
      ref={coverInputRef}
      type="file"
      accept="image/*"
      style={{ display: 'none' }}
      aria-label={t('cover.upload')}
      onChange={(event) => {
        const file = event.target.files?.[0]
        event.target.value = ''
        if (file === undefined) return
        // The cover travels with every read of the page, so it is stored at banner size.
        resizeDataUrl(file, (dataUrl) => {
          void commands.run('setDocMeta', { id: doc.id, cover: dataUrl }).then((outcome) => { if (!outcome.ok) report?.(outcome) })
        }, 1600, 'image/jpeg')
      }}
    />
  )
  const coverBanner = (
    <>
      {coverPresentation !== null && (
        <div
          className={css.cover}
          data-preset={coverPresentation.preset}
          style={coverPresentation.style}
        >
          {readOnly ? null : <div className={css.coverControls}>
            <Menu
              align="end"
              label={t('cover.change')}
              trigger={p => <Button ref={p.ref} variant="secondary" size="xs" onClick={p.onClick}>{t('cover.change')}</Button>}
              items={coverItems}
            />
            <Button variant="secondary" size="xs" onClick={() => { void commands.run('setDocMeta', { id: doc.id, cover: null }) }}>
              {t('cover.remove')}
            </Button>
          </div>}
        </div>
      )}
    </>
  )
  const titleField = (
    <InlineText
      as="h1"
      className={css.title}
      value={title}
      onChange={setTitle}
      onCommit={rename}
      readOnly={readOnly}
      placeholder={t('title.placeholder')}
      ariaLabel={t('title.label')}
      autoFocus={startsInTitle}
    />
  )
  const addActions = showHoverStrip && (
    <div className={layout === 'db' ? `${css.coverAct} ${css.dbHeadAct}` : css.coverAct}>
      {doc.icon === undefined && (
        <DocIconPicker
          t={t}
          value={doc.icon}
          onSelect={setIcon}
          trigger={p => <Button ref={p.ref} variant="ghost" size="xs" icon={<SmilePlus size={14} />} onClick={p.onClick}>{t('icon.add')}</Button>}
        />
      )}
      {coverPresentation === null && (
        <Menu
          align="start"
          label={t('cover.add')}
          trigger={p => <Button ref={p.ref} variant="ghost" size="xs" icon={<ImagePlus size={14} />} onClick={p.onClick}>{t('cover.add')}</Button>}
          items={coverItems}
        />
      )}
      {actions}
    </div>
  )

  if (layout === 'db') {
    return (
      <>
        {fileInput}
        {coverBanner}
        <header className={css.dbHead}>
          {addActions}
          <DocIconPicker
            t={t}
            value={doc.icon}
            onSelect={setIcon}
            trigger={p => (
              <button ref={p.ref} type="button" disabled={readOnly} className={css.dbHeadIcon} aria-label={t('icon.change')} aria-haspopup="dialog" aria-expanded={p.open} onClick={p.onClick}>
                {doc.icon === undefined ? <Table2 size={20} /> : docIcon(doc, 20)}
              </button>
            )}
          />
          {titleField}
          {children}
        </header>
      </>
    )
  }

  return (
    <article className={css.doc} aria-label={doc.title}>
      {fileInput}
      {coverBanner}
      <div className={css.docShell}>
        <div className={css.docMainCol}>
          <PageFrame width={width} pageId={doc.id} fullWidthToggle>
            <div className={`${css.chrome} ${coverPresentation === null ? '' : css.chromeHasCover}`}>
              {doc.icon !== undefined && (
                <DocIconPicker
                  t={t}
                  value={doc.icon}
                  onSelect={setIcon}
                  trigger={p => (
                    <button
                      disabled={readOnly}
                      ref={p.ref}
                      type="button"
                      className={css.icon}
                      aria-label={t('icon.change')}
                      aria-haspopup="dialog"
                      aria-expanded={p.open}
                      onClick={p.onClick}
                    >
                      {docIcon(doc, 20)}
                    </button>
                  )}
                />
              )}
              {addActions}
            </div>
            {titleField}
            {children}
          </PageFrame>
        </div>
        {aside}
      </div>
    </article>
  )
}
