/** Page titles retain their loaded value and unsaved input through remote refresh and navigation. */
import { useState } from 'react'
import { Button, Input, MarkdownText, isComposingKey } from '@moonweaveai/orsus-client-ui-primitives'
import type { SpaceTitleDraft } from './store.ts'
import type { SpaceTranslate } from './SpacePage.tsx'
import { displayPageTitle } from './page-title.ts'
import css from './SpacePageTitle.module.css'

/**
 * Render a title with shared draft recovery for the page heading and database rows.
 * @param props - saved title, retained draft, presentation, and compare-and-swap actions.
 * @returns an inline title editor and visible recovery actions after a failed save.
 */
export function SpacePageTitle({ title, draft, label, className, row = false, t, onDraft, onSave, onDiscard }: {
  readonly title: string
  readonly draft: SpaceTitleDraft | undefined
  readonly label: string
  readonly className?: string | undefined
  readonly row?: boolean
  readonly t: SpaceTranslate
  readonly onDraft: (title: string, expectedTitle: string) => void
  readonly onSave: (title: string, expectedTitle: string) => Promise<boolean>
  readonly onDiscard: () => void
}) {
  const [editing, setEditing] = useState(draft !== undefined)
  const save = (value: string): void => {
    if (draft?.status === 'saving') return
    if (value.trim() === '') return
    void onSave(value, draft?.expectedTitle ?? title).then((accepted) => {
      if (accepted) setEditing(false)
    })
  }
  const inputProps = {
    ...(className === undefined ? {} : { className }),
    'aria-label': label,
    'aria-invalid': draft?.status === 'error',
    value: draft?.title ?? title,
    disabled: draft?.status === 'saving',
    onFocus: () => { if (draft === undefined) onDraft(title, title) },
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      onDraft(event.target.value, draft?.expectedTitle ?? title)
    },
    onBlur: (event: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => { save(event.target.value) },
    onKeyDown: (event: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (event.key === 'Enter' && !isComposingKey(event)) {
        event.preventDefault()
        event.currentTarget.blur()
      }
    },
  }
  return <div className={row ? css.row : css.heading}>
    {row ? <Input {...inputProps} required /> : editing || draft !== undefined ? <textarea {...inputProps} autoFocus rows={1} /> : (
      <div className={className} role="textbox" tabIndex={0} aria-label={label}
        onFocus={() => { onDraft(title, title); setEditing(true) }}
        onClick={(event) => { event.preventDefault(); onDraft(title, title); setEditing(true) }}>
        <MarkdownText text={displayPageTitle(title, t('page.new'))} variant="compact" labels={{
          code: { copyLabel: t('markdown.copy'), copiedLabel: t('markdown.copied') },
          footnotes: t('markdown.footnotes'),
        }} />
      </div>
    )}
    {draft?.status !== 'error' ? null : <div className={css.error} role="alert">
      <span>{draft.error}</span>
      <Button size="sm" variant="ghost" onClick={() => { save(draft.title) }}>{t('editor.retry')}</Button>
      <Button size="sm" variant="ghost" onMouseDown={(event) => { event.preventDefault() }} onClick={() => {
        onDiscard()
        setEditing(false)
      }}>{t('editor.restoreServer')}</Button>
    </div>}
  </div>
}
