/**
 * Shared Notion-grade Space document chrome for pages, databases, and folders: cover banner, hover action strip
 * (Add icon / Add cover), interactive 3-tab icon picker (Emoji / Colored Lucide Icons / Upload), inline-editable
 * title, and full-width PageFrame.
 * @module @moonweaveai/cantilune-experimental-client-ui-docs/SpaceDocHeader
 */

import { useEffect, useState, type ReactNode } from 'react'
import { ImagePlus, SmilePlus } from 'lucide-react'
import { lab } from '@moonweaveai/cantilune-client-ui-primitives'
import type { DocsController } from './controller.ts'
import { DocIconPicker } from './DocIconPicker.tsx'
import type { DocsT } from './locales.ts'
import { docIcon } from './tree.ts'
import type { DocEntity } from './types.ts'
import css from './Docs.module.css'

const { Button, InlineText, Menu, PageFrame } = lab

/** Supported cover banner gradient preset names. */
export const COVER_PRESETS = ['aurora', 'dusk', 'ocean', 'forest', 'amber', 'slate'] as const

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
  const { t, commands, doc, width = 'read', aside, children } = props
  const [title, setTitle] = useState(doc.title)
  useEffect(() => { setTitle(doc.title) }, [doc.title, doc.id])

  const rename = (next: string): void => {
    const text = next.trim()
    if (text === '' || text === doc.title) { setTitle(doc.title); return }
    void commands.run('renameDoc', { id: doc.id, title: text })
  }

  const setIcon = (icon: string | null): void => {
    void commands.run('setDocIcon', { id: doc.id, icon })
  }

  const coverItems = [
    ...COVER_PRESETS.map(preset => ({
      id: preset,
      label: t(`cover.preset.${preset}`),
      checked: doc.cover === preset,
      onSelect: () => { void commands.run('setDocMeta', { id: doc.id, cover: preset }) },
    })),
    ...(doc.cover === undefined ? [] : [{ type: 'sep' as const }, {
      id: 'remove',
      label: t('cover.remove'),
      onSelect: () => { void commands.run('setDocMeta', { id: doc.id, cover: null }) },
    }]),
  ]

  const showHoverStrip = doc.icon === undefined || doc.cover === undefined

  return (
    <article className={css.doc} aria-label={doc.title}>
      {doc.cover !== undefined && (
        <div className={css.cover} data-preset={doc.cover}>
          <div className={css.coverControls}>
            <Menu
              align="end"
              label={t('cover.change')}
              trigger={p => <Button ref={p.ref} v="secondary" size="xs" onClick={p.onClick}>{t('cover.change')}</Button>}
              items={coverItems}
            />
            <Button v="secondary" size="xs" onClick={() => { void commands.run('setDocMeta', { id: doc.id, cover: null }) }}>
              {t('cover.remove')}
            </Button>
          </div>
        </div>
      )}
      <div className={css.docShell}>
        <div className={css.docMainCol}>
          <PageFrame width={width} pageId={doc.id} fullWidthToggle>
            <div className={`${css.chrome} ${doc.cover === undefined ? '' : css.chromeHasCover}`}>
              {doc.icon !== undefined && (
                <DocIconPicker
                  t={t}
                  value={doc.icon}
                  onSelect={setIcon}
                  trigger={p => (
                    <button
                      ref={p.ref}
                      type="button"
                      className={css.icon}
                      aria-label={t('icon.change')}
                      aria-haspopup="dialog"
                      aria-expanded={p.open}
                      onClick={p.onClick}
                    >
                      {docIcon(doc, 32)}
                    </button>
                  )}
                />
              )}
              {showHoverStrip && (
                <div className={css.coverAct}>
                  {doc.icon === undefined && (
                    <DocIconPicker
                      t={t}
                      value={doc.icon}
                      onSelect={setIcon}
                      trigger={p => <Button ref={p.ref} v="ghost" size="xs" icon={SmilePlus} onClick={p.onClick}>{t('icon.add')}</Button>}
                    />
                  )}
                  {doc.cover === undefined && (
                    <Menu
                      align="start"
                      label={t('cover.add')}
                      trigger={p => <Button ref={p.ref} v="ghost" size="xs" icon={ImagePlus} onClick={p.onClick}>{t('cover.add')}</Button>}
                      items={coverItems}
                    />
                  )}
                </div>
              )}
            </div>
            <InlineText
              as="h1"
              className={css.title}
              value={title}
              onChange={setTitle}
              onCommit={rename}
              placeholder={t('title.placeholder')}
              ariaLabel={t('title.label')}
            />
            {children}
          </PageFrame>
        </div>
        {aside}
      </div>
    </article>
  )
}
