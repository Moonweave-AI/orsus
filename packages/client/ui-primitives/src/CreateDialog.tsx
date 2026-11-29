// CreateDialog and SettingsDialog: the two dialog patterns composed from Dialog.

import type { ReactNode } from 'react'
import { Button } from './Button.tsx'
import { Dialog } from './Dialog.tsx'
import type { DialogDirty, DialogSize, DialogTabs } from './Dialog.tsx'
import { QuietArea } from './QuietField.tsx'
import { SettingRow } from './SettingRow.tsx'
import { Switch } from './Switch.tsx'
import css from './CreateDialog.module.css'

/**
 * Create dialog in the Linear pattern: context chip, borderless 20px title, borderless growing description,
 * a wrapping row of PropertyPills, and a footer with "Create more" on the left and Cancel plus the primary
 * action (with a Cmd+Enter hint) on the right. Dropping files calls `onFiles`.
 * @param props.heading - dialog accessible name.
 * @param props.context - chip content for the container; pass a PropertyPill or button so it can open a picker.
 * @param props.pills - PropertyPill elements (the "+ Label" pill last).
 * @param props.more - "Create more" switch state; omit `onMore` to hide the switch.
 * @param props.createLabel - localized primary action.
 * @param props.cancelLabel - localized cancel action.
 * @param props.closeLabel - localized accessible name of the close button.
 * @returns the dialog.
 */
export function CreateDialog({ heading, context, title, onTitle, titlePlaceholder, titleLabel, titleError, desc, onDesc, descPlaceholder, descLabel, pills, children, more, onMore, moreLabel, createLabel, cancelLabel, closeLabel, onCreate, onClose, disabled, onFiles, dropLabel, static: inline, size = 'lg', ...dirtyProps }: {
  heading: string
  context?: ReactNode
  title: string
  onTitle: (value: string) => void
  titlePlaceholder: string
  titleLabel?: string
  titleError?: string
  desc: string
  onDesc: (value: string) => void
  descPlaceholder: string
  descLabel?: string
  pills?: ReactNode
  children?: ReactNode
  more?: boolean
  onMore?: (value: boolean) => void
  /** Localized "Create more" label; required with `onMore`. */
  moreLabel?: string
  createLabel: string
  cancelLabel: string
  closeLabel: string
  onCreate: () => void
  onClose: () => void
  disabled?: boolean
  onFiles?: (files: File[]) => void
  dropLabel?: string
  static?: boolean
  size?: DialogSize
} & DialogDirty) {
  return (
    <Dialog
      {...dirtyProps}
      title={heading}
      size={size}
      static={inline ?? false}
      closeLabel={closeLabel}
      onClose={onClose}
      onSubmit={onCreate}
      {...(onFiles === undefined ? {} : { onFiles })}
      {...(dropLabel === undefined ? {} : { dropLabel })}
      className={css.create}
      head={<div className={css.context}>{context}</div>}
      footer={(
        <>
          {onMore !== undefined && moreLabel !== undefined && (
            <label className={css.more}><Switch size="sm" checked={more === true} onChange={onMore} label={moreLabel} /><span>{moreLabel}</span></label>
          )}
          <span className={css.grow} />
          <Button variant="ghost" onClick={onClose}>{cancelLabel}</Button>
          <Button variant="primary" kbd="⌘↵" disabled={disabled === true} onClick={onCreate}>{createLabel}</Button>
        </>
      )}
    >
      <input
        className={css.titleInput}
        data-autofocus
        aria-label={titleLabel ?? titlePlaceholder}
        aria-invalid={titleError === undefined ? undefined : true}
        value={title}
        placeholder={titlePlaceholder}
        maxLength={200}
        onChange={(event) => { onTitle(event.target.value) }}
      />
      {titleError !== undefined && <p className={css.error} role="alert">{titleError}</p>}
      <QuietArea bare value={desc} onChange={onDesc} placeholder={descPlaceholder} label={descLabel ?? descPlaceholder} rows={2} />
      {pills != null && <div className={css.pills}>{pills}</div>}
      {children}
    </Dialog>
  )
}

/** One danger-zone action: a description on the left and a text-style danger button on the right. */
export interface DangerItem {
  title: string
  desc?: string
  label: string
  onClick: () => void
}

/**
 * Settings and configure dialog. The first row is the thing's name, edited inline (`onTitle`); everything
 * else is `SettingRow`s. `danger` items form the last section, separated by space and never boxed; each
 * opens its own ConfirmDialog from the caller. Settings save in place, so there is no footer unless
 * `footer` is given (multi-field edits that apply together).
 * @param props.leading - art left of the editable name (avatar, icon).
 * @param props.tabs - underline tabs; pass the active tab's rows as children.
 * @param props.nameLabel - localized accessible name of the name field; required with `onTitle`.
 * @param props.danger - danger-zone actions.
 * @param props.dangerTitle - localized accessible name of the danger-zone section.
 * @returns the dialog.
 */
export function SettingsDialog({ title, onTitle, nameLabel, leading, description, tabs, children, danger, dangerTitle, footer, onClose, closeLabel, size = 'lg', static: inline, ...dirtyProps }: {
  title: string
  onTitle?: (value: string) => void
  nameLabel?: string
  leading?: ReactNode
  description?: string
  tabs?: DialogTabs
  children: ReactNode
  danger?: DangerItem[]
  dangerTitle?: string
  footer?: ReactNode
  onClose: () => void
  closeLabel: string
  size?: DialogSize
  static?: boolean
} & DialogDirty) {
  return (
    <Dialog
      {...dirtyProps}
      title={title}
      {...(onTitle === undefined && description !== undefined ? { description } : {})}
      size={size}
      static={inline ?? false}
      closeLabel={closeLabel}
      onClose={onClose}
      {...(tabs === undefined ? {} : { tabs })}
      {...(footer === undefined ? {} : { footer })}
      className={css.settings}
      {...(onTitle === undefined ? {} : {
        head: (
          <div className={css.name}>
            {leading}
            <div className={css.nameColumn}>
              <input className={css.nameInput} aria-label={nameLabel} value={title} onChange={(event) => { onTitle(event.target.value) }} />
              {description !== undefined && <p className={css.description}>{description}</p>}
            </div>
          </div>
        ),
      })}
    >
      <div className={css.rows}>{children}</div>
      {danger !== undefined && danger.length > 0 && (
        <section className={css.danger} aria-label={dangerTitle}>
          {danger.map(item => (
            <SettingRow
              key={item.title}
              label={item.title}
              {...(item.desc === undefined ? {} : { desc: item.desc })}
              control={<Button variant="danger-text" size="sm" className={css.dangerButton} onClick={item.onClick}>{item.label}</Button>}
            />
          ))}
        </section>
      )}
    </Dialog>
  )
}
