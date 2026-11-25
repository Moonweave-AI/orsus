/** File selection and reference actions owned by the channel composer. */
import { useRef, useState } from 'react'
import {
  Button, IconCloseOutlineRegular, IconLinkOutlineRegular, IconPaperclipOutlineRegular, IconPlusOutlineRegular, Menu,
} from '@moonweaveai/dsh-client-ui-primitives'
import type { SpaceChatTranslate } from './model.ts'
import css from './SpaceChat.module.css'

interface AddProps {
  readonly t: SpaceChatTranslate
  readonly busy: boolean
  readonly onFiles: (files: readonly File[], imagesOnly: boolean) => void
  readonly onReference: () => void
}

/**
 * Offer the browser's native file and image pickers and the channel's reference selector.
 * @param props - Localized labels, upload draft selection, and authorized reference selector.
 * @returns The add menu and its native file inputs.
 */
export function ComposerAdd({ t, busy, onFiles, onReference }: AddProps) {
  const [open, setOpen] = useState(false)
  const files = useRef<HTMLInputElement>(null)
  const images = useRef<HTMLInputElement>(null)
  return <>
    <Menu open={open} onClose={() => { setOpen(false) }} side="top" align="start" portal autoFocus dense
      anchor={<Button size="sm" variant="ghost" className={css.iconButton} disabled={busy}
        icon={<IconPlusOutlineRegular size={16} />} aria-label={t('composer.add')} aria-haspopup="menu" aria-expanded={open}
        onClick={() => { setOpen(current => !current) }} />}
      items={[
        { id: 'file', label: t('composer.uploadFile'), icon: <IconPaperclipOutlineRegular size={16} /> },
        { id: 'image', label: t('composer.attachImage'), icon: <IconPaperclipOutlineRegular size={16} /> },
        { id: 'reference', label: t('composer.reference'), icon: <IconLinkOutlineRegular size={16} /> },
      ]}
      onSelect={(id) => {
        setOpen(false)
        switch (id) {
          case 'file': files.current?.click(); break
          case 'image': images.current?.click(); break
          case 'reference': onReference(); break
        }
      }} />
    <input ref={files} type="file" hidden multiple onChange={({ currentTarget }) => {
      if (currentTarget.files !== null) onFiles(Array.from(currentTarget.files), false)
      currentTarget.value = ''
    }} />
    <input ref={images} type="file" hidden multiple accept="image/*" onChange={({ currentTarget }) => {
      if (currentTarget.files !== null) onFiles(Array.from(currentTarget.files), true)
      currentTarget.value = ''
    }} />
  </>
}

interface ChipProps {
  readonly t: SpaceChatTranslate
  readonly items: readonly { readonly id: string; readonly name: string; readonly kind: 'file' | 'reference' }[]
  readonly busy: boolean
  readonly onRemove: (id: string) => void
}

/**
 * List the selected files and references retained with the channel draft.
 * @param props - Selected items and their removal callback.
 * @returns One removable chip per selected item.
 */
export function ComposerChips({ t, items, busy, onRemove }: ChipProps) {
  if (items.length === 0) return null
  return <ul className={css.composerChips} aria-label={t('composer.attachments')}>
    {items.map(item => <li key={item.id}>
      {item.kind === 'file' ? <IconPaperclipOutlineRegular size={14} /> : <IconLinkOutlineRegular size={14} />}
      <span title={item.name}>{item.name}</span>
      <Button variant="ghost" size="sm" className={css.iconButton} type="button" disabled={busy}
        aria-label={t('composer.removeAttachment', { name: item.name })}
        icon={<IconCloseOutlineRegular size={12} />} onClick={() => { onRemove(item.id) }} />
    </li>)}
  </ul>
}
