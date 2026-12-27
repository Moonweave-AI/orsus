// CreateDialog and SettingsDialog: the two dialog patterns composed from Dialog.

import type { KeyboardEvent, ReactNode } from 'react'
import clsx from 'clsx'
import { Dialog } from './Dialog.tsx'
import { DiscardQuestion, useDiscardQuestion } from './DiscardQuestion.tsx'
import type { DialogDirty, DialogSize, DialogTabs } from './Dialog.tsx'
import { IconCloseOutlineRegular } from './icons/index.tsx'
import { Button as LabButton } from './Button.tsx'
import { Switch as LabSwitch } from './kit/Switch.tsx'
import { Modal } from './Modal.tsx'
import { QuietArea } from './QuietField.tsx'
import { SettingRow } from './SettingRow.tsx'
import dialogCss from './Dialog.module.css'
import css from './CreateDialog.module.css'
import { isComposingKey } from './keyboard-composition.ts'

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
 * @param props.soft - see the `soft` property of `Dialog`.
 * @returns the dialog.
 */
export function CreateDialog({ heading, context, title, onTitle, titlePlaceholder, titleLabel, titleError, desc, onDesc, descPlaceholder, descLabel, pills, children, more, onMore, moreLabel, createLabel, cancelLabel, closeLabel, onCreate, onClose, disabled, onFiles, dropLabel, static: inline, size = 'lg', soft, ...dirtyProps }: {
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
  soft?: boolean
} & DialogDirty) {
  return (
    <Dialog
      {...dirtyProps}
      title={heading}
      size={size}
      soft={soft}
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
          <LabButton variant="ghost" onClick={onClose}>{cancelLabel}</LabButton>
          <LabButton variant="primary" kbd="⌘↵" disabled={disabled === true} onClick={onCreate}>{createLabel}</LabButton>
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

/** One action of the last section: a description on the left and a text-style button on the right, red unless `reversible`. */
export interface DangerItem {
  title: string
  desc?: string
  label: string
  /** The action can be taken back from the same place, such as archiving; its button keeps the neutral color. */
  reversible?: boolean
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
  /** Puts the initial focus on the inline title input instead of the first body field. */
  titleFocus?: boolean
  /** Localized accessible name of the inline title input; required with `onTitle`. */
  nameLabel?: string
  /** Art left of the title or editable name (avatar, icon). */
  leading?: ReactNode
  /** Optional muted subtitle below the title. */
  description?: string
  /** Section tabs, placed by `layout`. */
  tabs?: DialogTabs
  /**
   * Where `tabs` go: underlined below the header (`'tabs'`, the default), or in a left rail beside a content pane
   * of fixed height (`'rail'`), for a dialog whose sections differ too much in height.
   */
  layout?: 'tabs' | 'rail'
  /** Optional trailing header controls rendered beside the close button in the rail layout. */
  headerExtra?: ReactNode
  /** Class of the dialog element. */
  className?: string | undefined
  /** See the `soft` property of `Dialog`. */
  soft?: boolean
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
  /** Width preset of the `'tabs'` layout and of dialogs without tabs (default `'lg'`). */
  size?: DialogSize
  /** Render inline without a portal or scrim. */
  static?: boolean
} & DialogDirty

/**
 * Settings and configure dialog. The first row is the thing's name, edited inline (`onTitle`); everything
 * else is `SettingRow`s. The `'rail'` layout keeps one height for all its tabs. `danger` items form the last section, separated by
 * space and never boxed; each opens its own ConfirmDialog from the caller.
 * @param props - Dialog title, optional inline rename handler, tabs, body rows, danger items, and close handler.
 * @returns the dialog.
 */
export function SettingsDialog(props: SettingsDialogProps) {
  const {
    title, onTitle, onTitleBlur, titleFocus, nameLabel, leading, description, tabs, layout = 'tabs', headerExtra, children, danger, dangerTitle,
    footer, onClose, closeLabel, size = 'lg', static: inline, dirty, discard, className, soft,
  } = props
  const { request: requestClose, question } = useDiscardQuestion(dirty === true ? discard : undefined, onClose)
  const dirtyProps = (dirty === true ? { dirty, discard } : {}) as DialogDirty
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
              control={<LabButton variant={item.reversible === true ? 'ghost' : 'danger-text'} size="sm" className={css.dangerButton} onClick={item.onClick}>{item.label}</LabButton>}
            />
          ))}
        </section>
      )}
    </>
  )

  const nameInput = onTitle === undefined
    ? undefined
    : (
      <input
        className={css.nameInput}
        aria-label={nameLabel}
        data-autofocus={titleFocus === true ? '' : undefined}
        value={title}
        onChange={(event) => { onTitle(event.target.value) }}
        onBlur={onTitleBlur}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !isComposingKey(event)) event.currentTarget.blur()
        }}
      />
    )

  if (layout === 'rail' && tabs !== undefined && tabs.items.length > 0) {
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
      <div className={dialogCss.splitLayout} hidden={question !== undefined}>
        <aside className={dialogCss.splitRail}>
          <div className={dialogCss.splitIdentity}>
            {leading}
            <div className={dialogCss.splitIdentityText}>
              {nameInput ?? <h2 className={dialogCss.title}>{title}</h2>}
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
            <LabButton size="sm" className={dialogCss.close} aria-label={closeLabel} onClick={requestClose} icon={<IconCloseOutlineRegular size={14} />} />
          </header>
          <div className={dialogCss.splitBody} data-dialog-part="body">{bodyContent}</div>
          {footer != null && <footer className={dialogCss.splitFooter} data-dialog-part="footer">{footer}</footer>}
        </div>
      </div>
    )
    const splitClass = clsx(
      dialogCss.dialog, soft === true && dialogCss.soft, question === undefined ? dialogCss.splitDialog : dialogCss.asking,
      css.settings, className,
    )
    const asked = question === undefined ? undefined : <DiscardQuestion {...question} />
    if (inline === true) {
      return (
        <div className={splitClass} role="dialog" aria-label={question?.labels.title ?? title} data-static>
          {splitContent}
          {asked}
        </div>
      )
    }
    return (
      <Modal open headless title={question?.labels.title ?? title} onClose={requestClose} className={splitClass}
        maskClassName={soft === true ? dialogCss.softScrim : undefined}>
        {splitContent}
        {asked === undefined ? undefined : <div className={dialogCss.card}>{asked}</div>}
      </Modal>
    )
  }

  return (
    <Dialog
      {...dirtyProps}
      title={title}
      {...(onTitle === undefined && description !== undefined ? { description } : {})}
      size={size}
      soft={soft}
      static={inline ?? false}
      closeLabel={closeLabel}
      onClose={onClose}
      {...(footer === undefined ? {} : { footer })}
      {...(tabs === undefined ? {} : { tabs })}
      className={clsx(css.settings, className)}
      {...(onTitle === undefined ? {} : {
        head: (
          <div className={css.name}>
            {leading}
            <div className={css.nameColumn}>
              {nameInput}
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
