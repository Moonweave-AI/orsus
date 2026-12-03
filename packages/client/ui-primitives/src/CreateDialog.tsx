// CreateDialog and SettingsDialog: the two dialog patterns composed from Dialog.

import { useCallback, useState, type KeyboardEvent, type ReactNode } from 'react'
import clsx from 'clsx'
import { ConfirmDialog, Dialog } from './Dialog.tsx'
import type { DialogDirty, DialogSize, DialogTabs } from './Dialog.tsx'
import { IconCloseOutlineRegular } from './icons/index.tsx'
import { Button as LabButton } from './lab/Button.tsx'
import { Switch as LabSwitch } from './lab/Switch.tsx'
import { Modal } from './Modal.tsx'
import { QuietArea } from './QuietField.tsx'
import { SettingRow } from './SettingRow.tsx'
import dialogCss from './Dialog.module.css'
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
            <label className={css.more}><LabSwitch size="sm" checked={more === true} onChange={onMore} label={moreLabel} /><span>{moreLabel}</span></label>
          )}
          <span className={css.grow} />
          <LabButton v="ghost" onClick={onClose}>{cancelLabel}</LabButton>
          <LabButton v="primary" kbd="⌘↵" disabled={disabled === true} onClick={onCreate}>{createLabel}</LabButton>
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

/** Props of {@link SettingsDialog}. */
export type SettingsDialogProps = {
  /** Dialog title or current editable name. */
  title: string
  /** Makes the title editable inline when supplied. */
  onTitle?: (value: string) => void
  /** Called when the inline title input loses focus, so callers can commit renames once instead of per keystroke. */
  onTitleBlur?: () => void
  /** Localized accessible name of the inline title input; required with `onTitle`. */
  nameLabel?: string
  /** Art left of the title or editable name (avatar, icon). */
  leading?: ReactNode
  /** Optional muted subtitle below the title. */
  description?: string
  /** Navigation tabs; when non-empty, renders a fixed-height two-column left-rail layout. */
  tabs?: DialogTabs
  /** Optional trailing header controls rendered beside the close button in the split layout. */
  headerExtra?: ReactNode
  /** Active section body rows. */
  children: ReactNode
  /** Danger-zone actions rendered below the body rows. */
  danger?: DangerItem[]
  /** Localized accessible name of the danger-zone section. */
  dangerTitle?: string
  /** Optional footer actions. */
  footer?: ReactNode
  /** Called when the dialog requests close. */
  onClose: () => void
  /** Localized accessible name of the close button. */
  closeLabel: string
  /** Width preset for single-column dialogs (default `'lg'`). */
  size?: DialogSize
  /** Render inline without a portal or scrim. */
  static?: boolean
} & DialogDirty

/**
 * Settings and configure dialog. The first row is the thing's name, edited inline (`onTitle`); everything
 * else is `SettingRow`s. When `tabs` is supplied, renders a fixed-height left-rail + right-content split
 * layout so tab switches produce zero height jump. `danger` items form the last section, separated by
 * space and never boxed; each opens its own ConfirmDialog from the caller.
 * @param props - Dialog title, optional inline rename handler, tabs, body rows, danger items, and close handler.
 * @returns the dialog.
 */
export function SettingsDialog(props: SettingsDialogProps) {
  const {
    title, onTitle, onTitleBlur, nameLabel, leading, description, tabs, headerExtra, children, danger, dangerTitle,
    footer, onClose, closeLabel, size = 'lg', static: inline, dirty, discard,
  } = props
  const [asking, setAsking] = useState(false)
  const requestClose = useCallback(() => {
    if (dirty === true) setAsking(true)
    else onClose()
  }, [dirty, onClose])
  const dirtyProps = (dirty === true && discard !== undefined ? { dirty, discard } : {}) as DialogDirty
  const bodyContent = (
    <>
      <div className={css.rows}>{children}</div>
      {danger !== undefined && danger.length > 0 && (
        <section className={css.danger} aria-label={dangerTitle}>
          {danger.map(item => (
            <SettingRow
              key={item.title}
              label={item.title}
              {...(item.desc === undefined ? {} : { desc: item.desc })}
              control={<LabButton v="danger-text" size="sm" className={css.dangerButton} onClick={item.onClick}>{item.label}</LabButton>}
            />
          ))}
        </section>
      )}
    </>
  )

  if (tabs !== undefined && tabs.items.length > 0) {
    const activeTab = tabs.items.find(item => item.id === tabs.value) ?? tabs.items[0]
    const onTabKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
      const index = tabs.items.findIndex(item => item.id === tabs.value)
      const count = tabs.items.length
      event.preventDefault()
      const nextIndex = event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? count - 1
          : ((index < 0 ? 0 : index) + (event.key === 'ArrowDown' ? 1 : -1) + count) % count
      const nextItem = tabs.items[nextIndex]
      if (nextItem !== undefined) {
        tabs.onChange(nextItem.id)
        const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')
        buttons[nextIndex]?.focus()
      }
    }
    const splitContent = (
      <div className={dialogCss.splitLayout}>
        <aside className={dialogCss.splitRail}>
          <div className={dialogCss.splitIdentity}>
            {leading}
            <div className={dialogCss.splitIdentityText}>
              {onTitle === undefined
                ? <h2 className={dialogCss.title}>{title}</h2>
                : (
                  <input
                    className={css.nameInput}
                    aria-label={nameLabel}
                    value={title}
                    onChange={(event) => { onTitle(event.target.value) }}
                    onBlur={onTitleBlur}
                    onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur() }}
                  />
                )}
              {description !== undefined && <p className={css.description}>{description}</p>}
            </div>
          </div>
          <div role="tablist" aria-orientation="vertical" aria-label={tabs.label} className={dialogCss.splitNav} onKeyDown={onTabKeyDown}>
            {tabs.items.map(item => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={item.id === tabs.value}
                className={dialogCss.splitTab}
                onClick={() => { tabs.onChange(item.id) }}
              >
                <span>{item.label}</span>
                {item.count !== undefined && <span className={dialogCss.splitTabCount}>{item.count}</span>}
              </button>
            ))}
          </div>
        </aside>
        <div className={dialogCss.splitMain}>
          <header className={dialogCss.splitHeader} data-dialog-part="header">
            <h2 className={dialogCss.splitTitle}>{activeTab?.label ?? title}</h2>
            {headerExtra !== undefined && <div className={dialogCss.splitHeaderExtra}>{headerExtra}</div>}
            <button type="button" className={dialogCss.close} aria-label={closeLabel} onClick={requestClose}>
              <IconCloseOutlineRegular size={14} />
            </button>
          </header>
          <div className={dialogCss.splitBody} data-dialog-part="body">{bodyContent}</div>
          {footer != null && <footer className={dialogCss.splitFooter} data-dialog-part="footer">{footer}</footer>}
        </div>
        {asking && discard !== undefined && (
          <ConfirmDialog
            title={discard.title}
            confirmLabel={discard.confirm}
            cancelLabel={discard.cancel}
            closeLabel={closeLabel}
            onClose={() => { setAsking(false) }}
            onConfirm={() => { setAsking(false); onClose() }}
          >
            {discard.body}
          </ConfirmDialog>
        )}
      </div>
    )
    if (inline === true) {
      return (
        <div className={clsx(dialogCss.dialog, dialogCss.splitDialog, css.settings)} role="dialog" aria-label={title} data-static>
          {splitContent}
        </div>
      )
    }
    return (
      <Modal open headless title={title} onClose={requestClose} className={clsx(dialogCss.dialog, dialogCss.splitDialog, css.settings)}>
        {splitContent}
      </Modal>
    )
  }

  return (
    <Dialog
      {...dirtyProps}
      title={title}
      {...(onTitle === undefined && description !== undefined ? { description } : {})}
      size={size}
      static={inline ?? false}
      closeLabel={closeLabel}
      onClose={onClose}
      {...(footer === undefined ? {} : { footer })}
      className={css.settings}
      {...(onTitle === undefined ? {} : {
        head: (
          <div className={css.name}>
            {leading}
            <div className={css.nameColumn}>
              <input
                className={css.nameInput}
                aria-label={nameLabel}
                value={title}
                onChange={(event) => { onTitle(event.target.value) }}
                onBlur={onTitleBlur}
                onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur() }}
              />
              {description !== undefined && <p className={css.description}>{description}</p>}
            </div>
          </div>
        ),
      })}
    >
      {bodyContent}
    </Dialog>
  )
}
